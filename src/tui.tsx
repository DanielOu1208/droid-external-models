import { Box, render, Text, useApp, useInput, usePaste, useWindowSize } from "ink";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import pkg from "../package.json";
import { cleanPastedKey, type Entry, type Model, type Plan, planProvider, toggleModel, verifyKey } from "./catalog";
import { findLeftovers, findStaleRefs, finishCleanup, fingerprint, isPreTicked, type Leftover, selectModels } from "./cleanup";
import { droidSettingsPath, readDroidSettings } from "./droid";
import { needsToolFix } from "./fixer";
import { type FoundKey, findKeys, importFingerprint } from "./importer";
import { allProviders, checkCustomProviders, PROVIDERS, type Provider } from "./providers";
import { launchdScheduler, type Scheduler } from "./schedule";
import { type HealthMap, readHealth, readKeys, readSettings, readState, removeKey, saveKey, type Settings, type State, updateSettings, updateState, writeSettings } from "./store";
import { type DroidSummary, fetchModelsDev, removeFromDroid, runSync, summarizeDroid } from "./sync";

type View =
	| { name: "home" }
	| { name: "provider"; id: string }
	| { name: "key"; id: string; returnTo: "home" | "provider" }
	| { name: "import" }
	| { name: "settings" }
	| { name: "cleanup" }
	| { name: "offerHealth"; duringSetup: boolean }
	| { name: "offerSchedule" };

type NoticeKind = "good" | "warn" | "bad";
interface Notice {
	kind: NoticeKind;
	text: string;
}

// Mirrors Factory Droid's factory-dark / factory-light palette:
// neutral borders/chrome, restrained Factory orange/terracotta for focus & navigation,
// and restrained Factory sage green for connected/ticked status marks.
interface Theme {
	primary: string;
	text: string;
	secondary: string;
	accentSoft: string;
	border: string;
	selected: string;
	warning: string;
	error: string;
	vision: string;
	reasoning: string;
	muted: string;
	helpKey: string;
	helpLabel: string;
}

const FACTORY_DARK: Theme = {
	primary: "#d75f00",
	text: "#eeeeee",
	secondary: "#a8a8a8",
	accentSoft: "#d7875f",
	border: "#585858",
	selected: "#7db87a",
	warning: "#ffaf00",
	error: "#d75f5f",
	vision: "#8fb9c9",
	reasoning: "#afafff",
	muted: "#767676",
	helpKey: "#d7875f",
	helpLabel: "#645e5a",
};

const FACTORY_LIGHT: Theme = {
	primary: "#d75f00",
	text: "#1a1a1a",
	secondary: "#4a4a4a",
	accentSoft: "#b35900",
	border: "#c0c0c0",
	selected: "#2e7d32",
	warning: "#e65100",
	error: "#c62828",
	vision: "#3d7a92",
	reasoning: "#0057a8",
	muted: "#6b6b6b",
	helpKey: "#b35900",
	helpLabel: "#8a8a8a",
};

const ThemeContext = createContext<Theme>(FACTORY_DARK);
const useTheme = () => useContext(ThemeContext);

const NOTICE_ICONS: Record<NoticeKind, string> = { good: "✓", warn: "▲", bad: "✕" };
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

type ModelFilter = "all" | "ticked" | "vision" | "reasoning";
type ModelSort = "newest" | "cheapest" | "context" | "name";
type HomeTab = "all" | "connected";

const MODEL_FILTERS: { id: ModelFilter; label: string }[] = [
	{ id: "all", label: "All" },
	{ id: "ticked", label: "Ticked" },
	{ id: "vision", label: "Vision" },
	{ id: "reasoning", label: "Reasoning" },
];

const MODEL_SORTS: { id: ModelSort; label: string }[] = [
	{ id: "newest", label: "Newest" },
	{ id: "cheapest", label: "Cheapest" },
	{ id: "context", label: "Context" },
	{ id: "name", label: "Name" },
];

interface Snapshot {
	settings: Settings;
	keys: Record<string, string>;
	state: State;
	summary: DroidSummary;
	providers: Provider[];
	droidEntries: Entry[];
	leftovers: Leftover[];
	staleRefs: { setting: string; value: string }[];
	health: HealthMap;
	providerProblems: string[];
	droidTheme: string;
}

function readDroidSafely(): Entry {
	try {
		return readDroidSettings();
	} catch {
		return {};
	}
}

function loadSnapshot(builtin: Provider[]): Snapshot {
	const settings = readSettings();
	const providers = allProviders(settings.customProviders, builtin);
	const keys = readKeys();
	const droid = readDroidSafely();
	return {
		settings,
		keys,
		state: readState(),
		summary: summarizeDroid(providers),
		providers,
		droidEntries: droid.customModels ?? [],
		leftovers: findLeftovers(droid, providers, keys),
		staleRefs: findStaleRefs(droid),
		health: readHealth(),
		providerProblems: checkCustomProviders(settings.customProviders, builtin).problems,
		droidTheme: typeof droid.theme === "string" ? droid.theme : "factory-dark",
	};
}

const formatTokens = (n?: number) => {
	if (!n) return "?";
	return n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}k`;
};

const formatPrice = (n?: number) => {
	if (n === undefined) return "?";
	if (n === 0) return "free";
	return n >= 10 ? `$${Math.round(n * 10) / 10}` : `$${Math.round(n * 100) / 100}`;
};

const formatProtocol = (p?: string) => (p === "generic-chat-completion-api" ? "chat" : p ?? "auto");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function timeAgo(iso?: string) {
	if (!iso) return "not synced yet";
	const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
	if (minutes < 1) return "synced just now";
	if (minutes < 60) return `synced ${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	return hours < 24 ? `synced ${hours}h ago` : `synced ${Math.round(hours / 24)}d ago`;
}

function openInBrowser(url: string) {
	Bun.spawn([process.platform === "darwin" ? "open" : "xdg-open", url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
}

function readSystemClipboard(): string | null {
	const commands: string[][] =
		process.platform === "darwin"
			? [["pbpaste"]]
			: [
					["wl-paste", "--no-newline"],
					["xclip", "-selection", "clipboard", "-o"],
					["xsel", "--clipboard", "--output"],
				];
	for (const cmd of commands) {
		try {
			const res = Bun.spawnSync(cmd, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
			if (res.exitCode === 0) return res.stdout.toString();
		} catch {
			// Try the next clipboard helper.
		}
	}
	return null;
}

function Spinner() {
	const theme = useTheme();
	const [frame, setFrame] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => setFrame(f => (f + 1) % SPINNER_FRAMES.length), 80);
		return () => clearInterval(timer);
	}, []);
	return <Text color={theme.primary}>{SPINNER_FRAMES[frame]}</Text>;
}

function Divider({ width }: { width: number }) {
	const theme = useTheme();
	return <Text color={theme.border}>{"─".repeat(Math.max(10, width))}</Text>;
}

interface FooterItem {
	key: string;
	label: string;
}

function FooterBar({ items }: { items: FooterItem[] }) {
	const theme = useTheme();
	return (
		<Box flexWrap="wrap">
			{items.map((item, i) => (
				<Text key={`${item.key}-${item.label}`}>
					{i > 0 ? <Text color={theme.helpLabel}> · </Text> : null}
					<Text color={theme.helpKey}>{item.key}</Text>
					<Text color={theme.helpLabel}> {item.label}</Text>
				</Text>
			))}
		</Box>
	);
}

function Screen({
	title,
	subtitle,
	right,
	footer,
	notice,
	busy,
	children,
}: {
	title: string;
	subtitle?: string;
	right?: string;
	footer: FooterItem[];
	notice?: Notice | null;
	busy?: string | null;
	children: ReactNode;
}) {
	const theme = useTheme();
	const { rows, columns } = useWindowSize();
	const innerWidth = Math.max(40, (columns || 80) - 2);
	const noticeColor = notice ? (notice.kind === "good" ? theme.selected : notice.kind === "warn" ? theme.warning : theme.error) : undefined;
	return (
		<Box flexDirection="column" height={rows || undefined} paddingX={1}>
			<Box justifyContent="space-between">
				<Box>
					<Text color={theme.primary}>◆ </Text>
					<Text bold color={theme.text}>
						{title}
					</Text>
					{subtitle ? <Text color={theme.muted}> {subtitle}</Text> : null}
				</Box>
				{right ? <Text color={theme.muted}>{right}</Text> : null}
			</Box>
			<Divider width={innerWidth} />
			<Box flexDirection="column" flexGrow={1}>
				{children}
			</Box>
			{busy ? (
				<Box>
					<Spinner />
					<Text color={theme.warning}> {busy}…</Text>
				</Box>
			) : notice ? (
				<Text color={noticeColor}>
					{NOTICE_ICONS[notice.kind]} {notice.text}
				</Text>
			) : null}
			<Divider width={innerWidth} />
			<FooterBar items={footer} />
		</Box>
	);
}

// Keeps the cursor in view on lists longer than the terminal.
function visibleWindow<T>(items: T[], cursor: number, height: number) {
	const safeHeight = Math.max(1, height);
	const start = Math.max(0, Math.min(cursor - Math.floor(safeHeight / 2), items.length - safeHeight));
	return {
		start,
		items: items.slice(start, start + safeHeight),
		hiddenBefore: start,
		hiddenAfter: Math.max(0, items.length - start - safeHeight),
	};
}

const moveCursor = (cursor: number, delta: number, count: number) => (count === 0 ? 0 : Math.max(0, Math.min(count - 1, cursor + delta)));

// Held or quickly pressed keys arrive before the next render, so the position can't live in render state alone.
function useListCursor(count: number) {
	const position = useRef(0);
	const [, rerender] = useState(0);
	position.current = moveCursor(position.current, 0, count);
	return {
		position: position.current,
		current: () => position.current,
		move(delta: number) {
			position.current = moveCursor(position.current, delta, count);
			rerender(n => n + 1);
		},
		jump(index: number) {
			position.current = moveCursor(index, 0, count);
			rerender(n => n + 1);
		},
		reset() {
			position.current = 0;
			rerender(n => n + 1);
		},
	};
}

function ProviderRow({ provider, active, snapshot, labelWidth }: { provider: Provider; active: boolean; snapshot: Snapshot; labelWidth: number }) {
	const theme = useTheme();
	const hasKey = Boolean(snapshot.keys[provider.id]);
	const rejected = hasKey && snapshot.state.rejected.includes(provider.id);
	const count = snapshot.summary.counts[provider.id] ?? 0;
	const [icon, color] = rejected ? ["!", theme.error] : hasKey ? ["●", theme.selected] : ["○", theme.muted];
	const detail = rejected ? "key rejected" : hasKey ? plural(count, "model") : "no key";
	return (
		<Box>
			<Text color={active ? theme.primary : undefined}>{active ? "› " : "  "}</Text>
			<Text color={color}>{icon} </Text>
			<Box width={labelWidth} marginRight={1}>
				<Text bold={active} color={active ? theme.text : undefined} wrap="truncate">
					{provider.label}
				</Text>
			</Box>
			<Text color={rejected ? theme.error : hasKey && count > 0 ? theme.secondary : theme.muted}>
				{detail}
			</Text>
		</Box>
	);
}

function ProviderPreview({ provider, snapshot, maxModels }: { provider: Provider; snapshot: Snapshot; maxModels: number }) {
	const theme = useTheme();
	const key = snapshot.keys[provider.id];
	const rejected = Boolean(key && snapshot.state.rejected.includes(provider.id));
	const selectedIds = snapshot.settings.selected[provider.id] ?? [];
	const health = snapshot.settings.healthCheck ? snapshot.health[provider.id] : undefined;
	const visibleModels = selectedIds.slice(0, Math.max(2, maxModels));
	const overflow = Math.max(0, selectedIds.length - visibleModels.length);

	return (
		<Box flexDirection="column" borderStyle="round" borderColor={rejected ? theme.error : theme.border} paddingX={1} flexGrow={1}>
			<Box justifyContent="space-between">
				<Text bold color={theme.text} wrap="truncate">
					{provider.label}
				</Text>
				<Text color={provider.tested ? theme.selected : theme.muted}>
					{provider.tested ? "verified" : "untested"}
				</Text>
			</Box>
			<Box marginTop={1} flexDirection="column">
				<Text>
					Status:{" "}
					{rejected ? (
						<Text color={theme.error} bold>
							! Key rejected
						</Text>
					) : key ? (
						<Text>
							<Text color={theme.selected}>●</Text>
							<Text color={theme.text}> Connected </Text>
							<Text color={theme.muted}>(••••••••{key.slice(-4)})</Text>
						</Text>
					) : (
						<Text color={theme.muted}>○ No API key saved</Text>
					)}
				</Text>
				{provider.baseUrl ? (
					<Text color={theme.muted} wrap="truncate">
						API: {provider.baseUrl}
					</Text>
				) : null}
				{provider.envNames.length > 0 ? (
					<Text color={theme.muted} wrap="truncate">
						Env: {provider.envNames.join(", ")}
					</Text>
				) : null}
				{provider.keyUrl ? (
					<Text color={theme.muted} wrap="truncate">
						Keys: {provider.keyUrl}
					</Text>
				) : null}
			</Box>
			<Box marginTop={1} flexDirection="column" flexGrow={1}>
				<Text bold color={theme.text}>
					Ticked models{" "}
					<Text color={theme.muted} bold={false}>
						({selectedIds.length})
					</Text>
				</Text>
				{visibleModels.length > 0 ? (
					visibleModels.map(id => {
						const failed = health?.[id]?.status === "failed";
						const ok = health?.[id]?.status === "ok";
						return (
							<Text key={id} wrap="truncate">
								<Text color={failed ? theme.error : theme.selected}>{failed ? "! " : ok ? "✓ " : "• "}</Text>
								<Text color={theme.secondary}>{id}</Text>
							</Text>
						);
					})
				) : (
					<Text color={theme.muted}>{key ? "None ticked yet. Press Enter to browse models." : "Press Enter to browse, or a to paste your API key."}</Text>
				)}
				{overflow > 0 ? <Text color={theme.muted}>… +{overflow} more</Text> : null}
			</Box>
		</Box>
	);
}

// Older models that overlap with this app and haven't been dealt with.
const leftoversToReview = (snapshot: Snapshot) => snapshot.leftovers.filter(l => l.kind !== "other" && !snapshot.state.keptLeftovers.includes(fingerprint(l)));

function Home(props: {
	snapshot: Snapshot;
	found: number;
	notice: Notice | null;
	busy: string | null;
	onOpen: (id: string) => void;
	onAddKey: (id: string) => void;
	onOpenUrl: (url: string) => void;
	onRefresh: () => void;
	onSync: () => void;
	onImport: () => void;
	onCleanup: () => void;
	onSettings: () => void;
	onQuit: () => void;
}) {
	const theme = useTheme();
	const { snapshot, found } = props;
	const toReview = leftoversToReview(snapshot).length;
	const canCleanUp = snapshot.leftovers.length > 0;
	const { rows, columns } = useWindowSize();
	const [filter, setFilter] = useState<string | null>(null);
	const [tab, setTab] = useState<HomeTab>("all");
	const connectedCount = Object.keys(snapshot.keys).length;

	const list = useMemo(() => {
		const hasKey = (p: Provider) => (snapshot.keys[p.id] ? 0 : 1);
		const sorted = snapshot.providers
			.map((p, i) => ({ p, i }))
			.sort((a, b) => hasKey(a.p) - hasKey(b.p) || a.i - b.i)
			.map(({ p }) => p);
		const tabbed = tab === "connected" ? sorted.filter(p => Boolean(snapshot.keys[p.id])) : sorted;
		if (!filter) return tabbed;
		const q = filter.toLowerCase();
		return tabbed.filter(p => p.label.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.envNames.some(env => env.toLowerCase().includes(q)));
	}, [snapshot, filter, tab]);

	const cursor = useListCursor(list.length);
	const currentProvider = list[cursor.position];

	const openCurrent = () => {
		const provider = list[cursor.current()];
		if (provider) props.onOpen(provider.id);
	};

	useInput((input, key) => {
		if (key.upArrow) return cursor.move(-1);
		if (key.downArrow) return cursor.move(1);
		if (key.pageUp || (key.ctrl && input === "u")) return cursor.move(-10);
		if (key.pageDown || (key.ctrl && input === "d")) return cursor.move(10);
		if (key.return) return openCurrent();
		if (filter !== null) {
			if (key.escape) return setFilter(null);
			if (key.backspace || key.delete) return setFilter(current => (current ?? "").slice(0, -1));
			if (input && !key.ctrl && !key.meta) {
				cursor.reset();
				setFilter(current => (current ?? "") + input);
			}
			return;
		}
		if (key.tab) {
			cursor.reset();
			return setTab(current => (current === "all" ? "connected" : "all"));
		}
		if (input === "k") return cursor.move(-1);
		if (input === "j") return cursor.move(1);
		if (input === "g") return cursor.jump(0);
		if (input === "G") return cursor.jump(list.length - 1);
		if (input === "/" || (key.ctrl && input === "f")) return setFilter("");
		if (input === "a" && currentProvider) return props.onAddKey(currentProvider.id);
		if (input === "o" && currentProvider?.keyUrl) return props.onOpenUrl(currentProvider.keyUrl);
		if (input === "r" && !props.busy) return props.onRefresh();
		if (input === "s" && !props.busy) return props.onSync();
		if (input === "i" && found > 0) return props.onImport();
		if (input === "c" && canCleanUp) return props.onCleanup();
		if (input === ",") return props.onSettings();
		if (input === "q") return props.onQuit();
	});

	const wide = (columns || 80) >= 96;
	const banners = (connectedCount === 0 ? 2 : 0) + (found > 0 ? 1 : 0) + (toReview > 0 ? 1 : 0) + snapshot.providerProblems.length;
	const listHeight = Math.max(4, (rows || 24) - 10 - banners);
	const win = visibleWindow(list, cursor.position, listHeight);
	const right = snapshot.summary.unreadable ? "Droid's settings are unreadable" : `${plural(snapshot.summary.total, "model")} in Droid · ${timeAgo(snapshot.state.lastSyncAt)}`;

	const footer: FooterItem[] =
		filter !== null
			? [
					{ key: "type", label: "search" },
					{ key: "↑↓", label: "move" },
					{ key: "enter", label: "open" },
					{ key: "esc", label: "clear" },
				]
			: [
					{ key: "↑↓", label: "move" },
					{ key: "enter", label: "open" },
					...(wide ? [{ key: "a", label: "key" }] : []),
					{ key: "/", label: "search" },
					...(wide ? [{ key: "tab", label: tab === "all" ? "connected" : "all" }] : []),
					...(wide ? [{ key: "r", label: "refresh" }] : []),
					{ key: "s", label: "sync" },
					...(found > 0 ? [{ key: "i", label: "import" }] : []),
					...(canCleanUp ? [{ key: "c", label: "clean up" }] : []),
					{ key: ",", label: "settings" },
					{ key: "q", label: "quit" },
				];

	const labelWidth = wide ? 28 : Math.min(34, Math.max(22, (columns || 80) - 22));

	return (
		<Screen title="droid-models" subtitle={`v${pkg.version}`} right={right} notice={props.notice} busy={props.busy} footer={footer}>
			{connectedCount === 0 ? (
				<Box marginBottom={1}>
					<Text>Pick a provider and press Enter to add your key, then tick the models you want in Droid.</Text>
				</Box>
			) : null}
			{found > 0 ? (
				<Box>
					<Text color={theme.warning}>▲ Found {plural(found, "key")} on this computer. Press i to review and import.</Text>
				</Box>
			) : null}
			{toReview > 0 ? (
				<Box>
					<Text color={theme.warning}>▲ {plural(toReview, "older model")} in Droid overlap with this app. Press c to review.</Text>
				</Box>
			) : null}
			{snapshot.providerProblems.map(problem => (
				<Text key={problem} color={theme.warning}>
					▲ {problem}
				</Text>
			))}

			<Box justifyContent="space-between" marginTop={banners > 0 ? 1 : 0}>
				<Box>
					<Text bold={tab === "all"} color={tab === "all" ? theme.accentSoft : theme.muted}>
						{tab === "all" ? `[All ${snapshot.providers.length}]` : ` All ${snapshot.providers.length} `}
					</Text>
					<Text> </Text>
					<Text bold={tab === "connected"} color={tab === "connected" ? theme.accentSoft : theme.muted}>
						{tab === "connected" ? `[Connected ${connectedCount}]` : ` Connected ${connectedCount} `}
					</Text>
				</Box>
				<Text color={theme.muted}>{list.length > 0 ? `${cursor.position + 1} / ${list.length}` : "0 / 0"}</Text>
			</Box>

			<Box>
				{filter !== null ? (
					<Text>
						<Text bold color={theme.accentSoft}>Search: </Text>
						<Text color={theme.text}>{filter}▏</Text>
						<Text color={theme.muted}> ({list.length})</Text>
					</Text>
				) : (
					<Text color={theme.muted}>Search: press / or Ctrl+F to filter providers…</Text>
				)}
			</Box>

			<Box flexGrow={1} gap={2}>
				<Box flexDirection="column" width={wide ? 48 : undefined} flexGrow={wide ? 0 : 1}>
					{win.hiddenBefore > 0 ? <Text color={theme.muted}>  ↑ {win.hiddenBefore} above</Text> : null}
					{win.items.map(provider => (
						<ProviderRow key={provider.id} provider={provider} active={provider.id === currentProvider?.id} snapshot={snapshot} labelWidth={labelWidth} />
					))}
					{list.length === 0 ? <Text color={theme.muted}>{tab === "connected" && !filter ? "No connected providers yet. Press Tab to see all providers." : "No providers match."}</Text> : null}
					{win.hiddenAfter > 0 ? <Text color={theme.muted}>  ↓ {win.hiddenAfter} more</Text> : null}
				</Box>
				{wide && currentProvider ? <ProviderPreview provider={currentProvider} snapshot={snapshot} maxModels={Math.max(4, listHeight - 8)} /> : null}
			</Box>
		</Screen>
	);
}

function ModelDetailCard({
	model,
	provider,
	ticked,
	failingReason,
	isMissing,
	compact,
}: {
	model: Model;
	provider: Provider;
	ticked: boolean;
	failingReason?: string;
	isMissing: boolean;
	compact: boolean;
}) {
	const theme = useTheme();
	const fixed = needsToolFix(provider, model.id);
	const priceSummary =
		model.inputPrice !== undefined || model.outputPrice !== undefined
			? model.inputPrice === 0 && model.outputPrice === 0
				? "Free"
				: `${formatPrice(model.inputPrice)} in / ${formatPrice(model.outputPrice)} out per M`
			: "Price unknown";
	const note = failingReason
		? { color: theme.error, text: `Kept out of Droid: ${failingReason}. Checked again at the next sync.` }
		: isMissing
			? { color: theme.warning, text: `${provider.label} doesn't list this right now. It stays until you untick it.` }
			: null;

	if (compact) {
		return (
			<Box flexDirection="column">
				<Text color={theme.muted} wrap="truncate">
					{model.name} · {formatTokens(model.context)} ctx · {formatTokens(model.output)} out · {priceSummary}
					{model.image ? " · vision" : ""}
					{model.reasoning ? " · reasoning" : ""}
				</Text>
				{note ? <Text color={note.color}>{note.text}</Text> : null}
			</Box>
		);
	}

	return (
		<Box flexDirection="column" borderStyle="round" borderColor={note ? note.color : theme.border} paddingX={1}>
			<Box justifyContent="space-between">
				<Text wrap="truncate">
					<Text bold color={theme.text}>{model.name}</Text>
					{model.name !== model.id ? <Text color={theme.muted}> ({model.id})</Text> : null}
				</Text>
				<Text>
					<Text color={theme.muted}>{formatProtocol(model.droidProvider)}</Text>
					{fixed ? <Text color={theme.warning}> · tool-fix</Text> : null}
					{ticked ? <Text color={failingReason ? theme.error : theme.selected}> · {failingReason ? "failing" : "in Droid"}</Text> : <Text color={theme.muted}> · not added</Text>}
				</Text>
			</Box>
			<Text color={theme.muted} wrap="truncate">
				Context {formatTokens(model.context)} · Max out {formatTokens(model.output)} · {priceSummary} · {model.image ? "Vision" : "Text-only"}
				{model.reasoning ? ` · Reasoning${model.efforts?.length ? ` (${model.efforts.join("/")})` : ""}` : ""}
				{model.released ? ` · ${model.released}` : ""}
			</Text>
			{note ? <Text color={note.color}>{note.text}</Text> : null}
		</Box>
	);
}

function orderedModels(loaded: Plan, selectedIds: string[]): Model[] {
	const picked = new Set(selectedIds);
	const listed = new Set(loaded.available.map(m => m.id));
	const selected = loaded.available.filter(m => picked.has(m.id));
	const notListed: Model[] = selectedIds.filter(id => !listed.has(id)).map(id => ({ id, name: id, released: "", deprecated: false }));
	return [...selected, ...notListed, ...loaded.available.filter(m => !picked.has(m.id))];
}

function ProviderScreen(props: {
	provider: Provider;
	snapshot: Snapshot;
	cachedPlan?: Plan;
	onPlanLoaded: (cacheKey: string, plan: Plan) => void;
	onNotice: (notice: Notice | null) => void;
	notice: Notice | null;
	busy: string | null;
	onBack: (changed: boolean) => void;
	onSyncNow: () => Promise<void>;
	onAddKey: () => void;
	onRemoveKey: () => void;
	onOpenUrl: (url: string) => void;
	onToggle: (modelId: string) => void;
}) {
	const theme = useTheme();
	const { provider, snapshot } = props;
	const key = snapshot.keys[provider.id] ?? null;
	const cacheKey = `${provider.id}:${key ?? ""}`;
	const { rows, columns } = useWindowSize();
	const [plan, setPlan] = useState<Plan | null>(props.cachedPlan ?? null);
	const [models, setModels] = useState<Model[]>(() => (props.cachedPlan ? orderedModels(props.cachedPlan, snapshot.settings.selected[provider.id] ?? []) : []));
	const [refreshing, setRefreshing] = useState(false);
	const [search, setSearch] = useState<string | null>(null);
	const [searchTyping, setSearchTyping] = useState(false);
	const [filterMode, setFilterMode] = useState<ModelFilter>("all");
	const [sortMode, setSortMode] = useState<ModelSort>("newest");
	const [confirming, setConfirming] = useState(false);
	const [dirty, setDirty] = useState(false);
	const changed = useRef(false);
	const mounted = useRef(true);
	const requestSeq = useRef(0);

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const loadCatalog = async (forceRefresh: boolean) => {
		const seq = ++requestSeq.current;
		if (forceRefresh) setRefreshing(true);
		const previousIds = new Set(plan?.available.map(m => m.id) ?? []);
		const modelsDev = await fetchModelsDev(snapshot.settings, forceRefresh);
		const loaded = await planProvider(provider, key, snapshot.settings, modelsDev);
		if (!mounted.current || seq !== requestSeq.current) return;
		props.onPlanLoaded(cacheKey, loaded);
		setPlan(loaded);
		// Ticked models come first, then the rest with the newest at the top. The order holds while ticking.
		setModels(orderedModels(loaded, readSettings().selected[provider.id] ?? []));
		if (forceRefresh) {
			setRefreshing(false);
			if (loaded.keyRejected) {
				props.onNotice({ kind: "bad", text: `${provider.label} rejected this key.` });
			} else {
				const added = loaded.available.filter(m => !previousIds.has(m.id)).length;
				const delta = previousIds.size > 0 && added > 0 ? ` (+${added} new)` : "";
				props.onNotice({ kind: "good", text: `Refreshed ${provider.label}: ${plural(loaded.available.length, "model")} available${delta} (${loaded.listSource}).` });
			}
		}
	};

	// biome-ignore lint: reload only when the provider or key changes, not on each pick.
	useEffect(() => {
		void loadCatalog(false);
	}, [provider.id, key]);

	// Results only count for users who opted in to health checks.
	const health = snapshot.settings.healthCheck ? snapshot.health[provider.id] : undefined;
	const ticked = useMemo(() => new Set(snapshot.settings.selected[provider.id] ?? []), [snapshot.settings, provider.id]);
	const isFailing = (id: string) => ticked.has(id) && health?.[id]?.status === "failed";
	const inDroid = [...ticked].filter(id => !isFailing(id)).length;

	const order = useMemo(() => {
		let list = models;
		if (filterMode === "ticked") list = list.filter(m => ticked.has(m.id));
		else if (filterMode === "vision") list = list.filter(m => Boolean(m.image));
		else if (filterMode === "reasoning") list = list.filter(m => Boolean(m.reasoning));

		if (search) {
			const q = search.toLowerCase();
			list = list.filter(m => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
		}

		if (sortMode === "newest") return list;
		const copy = [...list];
		if (sortMode === "cheapest") {
			copy.sort((a, b) => (a.outputPrice ?? Number.POSITIVE_INFINITY) - (b.outputPrice ?? Number.POSITIVE_INFINITY) || a.id.localeCompare(b.id));
		} else if (sortMode === "context") {
			copy.sort((a, b) => (b.context ?? -1) - (a.context ?? -1) || a.id.localeCompare(b.id));
		} else if (sortMode === "name") {
			copy.sort((a, b) => a.id.localeCompare(b.id));
		}
		return copy;
	}, [models, filterMode, search, sortMode, ticked]);

	const cursor = useListCursor(order.length);

	const tickCurrent = () => {
		const model = order[cursor.current()];
		if (!model) return;
		changed.current = true;
		setDirty(true);
		props.onToggle(model.id);
	};

	const syncNow = () => {
		if (!key || props.busy) return;
		changed.current = false;
		setDirty(false);
		void props.onSyncNow();
	};

	useInput((input, inkKey) => {
		if (confirming) {
			if (input === "y") props.onRemoveKey();
			else setConfirming(false);
			return;
		}
		if (inkKey.upArrow) return cursor.move(-1);
		if (inkKey.downArrow) return cursor.move(1);
		if (inkKey.pageUp || (inkKey.ctrl && input === "u")) return cursor.move(-10);
		if (inkKey.pageDown || (inkKey.ctrl && input === "d")) return cursor.move(10);
		if (input === " ") return tickCurrent();
		if (searchTyping) {
			if (inkKey.escape) {
				cursor.reset();
				setSearchTyping(false);
				return setSearch(null);
			}
			if (inkKey.return) {
				setSearchTyping(false);
				if (!search) setSearch(null);
				return;
			}
			if (inkKey.backspace || inkKey.delete) return setSearch(current => (current ?? "").slice(0, -1));
			if (input && !inkKey.ctrl && !inkKey.meta) {
				cursor.reset();
				setSearch(current => (current ?? "") + input);
			}
			return;
		}
		if (inkKey.escape) {
			if (search !== null) {
				cursor.reset();
				return setSearch(null);
			}
			return props.onBack(changed.current);
		}
		if (inkKey.tab) {
			cursor.reset();
			const idx = MODEL_FILTERS.findIndex(f => f.id === filterMode);
			return setFilterMode(MODEL_FILTERS[(idx + 1) % MODEL_FILTERS.length]!.id);
		}
		if (input === "S") {
			cursor.reset();
			const idx = MODEL_SORTS.findIndex(s => s.id === sortMode);
			return setSortMode(MODEL_SORTS[(idx + 1) % MODEL_SORTS.length]!.id);
		}
		if (input === "r" && !refreshing && !props.busy) return void loadCatalog(true);
		if (input === "s" && key) return syncNow();
		if (input === "k") return cursor.move(-1);
		if (input === "j") return cursor.move(1);
		if (input === "g") return cursor.jump(0);
		if (input === "G") return cursor.jump(order.length - 1);
		if (input === "/" || (inkKey.ctrl && input === "f")) {
			setSearch(current => current ?? "");
			return setSearchTyping(true);
		}
		if (input === "a" || (inkKey.return && !key)) return props.onAddKey();
		if (input === "d" && key) return setConfirming(true);
		if (input === "o" && provider.keyUrl) return props.onOpenUrl(provider.keyUrl);
	});

	const rejected = plan?.keyRejected || (key !== null && snapshot.state.rejected.includes(provider.id));
	const activeModel = order[cursor.position];
	const activeId = activeModel?.id ?? "";
	const compactDetail = (rows || 24) < 20;
	const detailHeight = activeModel ? (compactDetail ? 2 : 5) : 0;
	const reserved = 12 + detailHeight + (!key || confirming ? 2 : 0);
	const win = visibleWindow(order, cursor.position, Math.max(3, (rows || 24) - reserved));
	const wide = (columns || 80) >= 96;
	const showCaps = wide;
	const fixedCols = 6 + (showCaps ? 11 : 0) + 8 + 9 + 12 + 2;
	const idWidth = Math.max(18, (columns || 80) - fixedCols);
	const keyLine = key ? `••••••••${key.slice(-4)}` : "none yet";

	const footer: FooterItem[] = confirming
		? [
				{ key: "y", label: "remove" },
				{ key: "any key", label: "cancel" },
			]
		: searchTyping
			? [
					{ key: "type", label: "search" },
					{ key: "↑↓", label: "move" },
					{ key: "space", label: "tick" },
					{ key: "enter", label: "keep filter" },
					{ key: "esc", label: "clear" },
				]
			: wide
				? [
						{ key: "↑↓", label: "move" },
						{ key: "space", label: "tick" },
						{ key: "/", label: "search" },
						{ key: "tab", label: "filter" },
						{ key: "S", label: "sort" },
						{ key: "r", label: "refresh" },
						...(key && dirty ? [{ key: "s", label: "sync" }] : []),
						{ key: "a", label: "key" },
						...(key ? [{ key: "d", label: "remove" }] : []),
						...(provider.keyUrl && (columns || 80) >= 112 ? [{ key: "o", label: "keys" }] : []),
						{ key: "esc", label: search !== null ? "clear" : "back" },
					]
				: [
						{ key: "↑↓", label: "move" },
						{ key: "space", label: "tick" },
						{ key: "/", label: "search" },
						{ key: "tab", label: "filter" },
						{ key: "r", label: "refresh" },
						...(key && dirty ? [{ key: "s", label: "sync" }] : []),
						{ key: "a", label: "key" },
						{ key: "esc", label: search !== null ? "clear" : "back" },
					];

	return (
		<Screen
			title={provider.label}
			subtitle={dirty && key ? "• unsaved changes" : undefined}
			right={provider.tested ? undefined : "untested with a real key"}
			notice={props.notice}
			busy={props.busy ?? (refreshing ? `Refreshing ${provider.label}` : null)}
			footer={footer}
		>
			<Box justifyContent="space-between">
				<Text>
					Key: <Text color={rejected ? theme.error : key ? theme.selected : theme.muted}>{keyLine}</Text>
					{rejected ? <Text color={theme.error}> rejected by {provider.label}. Press a to replace it.</Text> : null}
				</Text>
				{provider.keyUrl ? (
					<Text color={theme.muted} wrap="truncate">
						Get a key: {provider.keyUrl}
					</Text>
				) : null}
			</Box>

			{confirming ? (
				<Box marginTop={1} borderStyle="round" borderColor={theme.warning} paddingX={1}>
					<Text color={theme.warning}>Remove this key and take {provider.label}'s models out of Droid? (y/n)</Text>
				</Box>
			) : !key ? (
				<Box marginTop={1}>
					<Text color={theme.accentSoft} bold>
						Press Enter to add your key.
					</Text>
					<Text color={theme.muted}> You can also preview and pre-tick models below.</Text>
				</Box>
			) : null}

			<Box marginTop={1} flexDirection="column" flexGrow={1}>
				{!plan ? (
					<Box>
						<Spinner />
						<Text color={theme.muted}> Loading models…</Text>
					</Box>
				) : null}
				{plan && !plan.keyRejected ? (
					<Box justifyContent="space-between">
						<Text bold color={theme.text}>
							{key ? `${inDroid} in Droid` : `${ticked.size} ticked`}
							<Text color={theme.muted} bold={false}>
								{" "}of {plan.available.length} available (list from {plan.listSource})
							</Text>
						</Text>
						<Text color={theme.muted}>
							{order.length > 0 ? `${cursor.position + 1} / ${order.length}` : "0 / 0"}
						</Text>
					</Box>
				) : null}

				{plan && !plan.keyRejected && models.length > 0 ? (
					<Box justifyContent="space-between">
						<Box>
							{MODEL_FILTERS.map(f => {
								const active = filterMode === f.id;
								const label = f.id === "ticked" ? `${f.label} (${ticked.size})` : f.label;
								return (
									<Text key={f.id} bold={active} color={active ? theme.accentSoft : theme.muted}>
										{active ? `[${label}] ` : ` ${label}  `}
									</Text>
								);
							})}
						</Box>
						<Text color={theme.muted}>
							Sort: <Text color={theme.accentSoft}>{MODEL_SORTS.find(s => s.id === sortMode)?.label}</Text>
						</Text>
					</Box>
				) : null}

				{plan?.listSource === "nowhere" && !plan.keyRejected ? <Text color={theme.muted}>Models will load after you add a key.</Text> : null}

				{plan && !plan.keyRejected && models.length > 0 ? (
					<Box>
						{search !== null ? (
							<Text>
								<Text bold color={theme.accentSoft}>Search: </Text>
								<Text color={theme.text}>
									{search}
									{searchTyping ? "▏" : ""}
								</Text>
								<Text color={theme.muted}> ({order.length}{!searchTyping ? " · Esc to clear" : ""})</Text>
							</Text>
						) : (
							<Text color={theme.muted}>Search: press / or Ctrl+F to filter models…</Text>
						)}
					</Box>
				) : null}

				{win.items.length > 0 ? (
					<Box>
						<Box width={6} />
						<Box width={idWidth}>
							<Text color={theme.muted}>model</Text>
						</Box>
						{showCaps ? (
							<Box width={11}>
								<Text color={theme.muted}>caps</Text>
							</Box>
						) : null}
						<Box width={8}>
							<Text color={theme.muted}>context</Text>
						</Box>
						<Box width={9}>
							<Text color={theme.muted}>$/M out</Text>
						</Box>
						<Text color={theme.muted}>released</Text>
					</Box>
				) : null}

				{win.hiddenBefore > 0 ? <Text color={theme.muted}>  ↑ {win.hiddenBefore} above</Text> : null}
				{(search || filterMode !== "all") && order.length === 0 ? <Text color={theme.muted}>No models match.</Text> : null}

				{win.items.map((m, i) => {
					const active = win.start + i === cursor.position;
					const isTicked = ticked.has(m.id);
					return (
						<Box key={m.id}>
							<Text color={active ? theme.primary : undefined}>{active ? "› " : "  "}</Text>
							{isFailing(m.id) ? <Text color={theme.error}>[!] </Text> : <Text color={isTicked ? theme.selected : theme.muted}>{isTicked ? "[x] " : "[ ] "}</Text>}
							<Box width={idWidth}>
								<Text bold={active} color={active ? theme.text : undefined} wrap="truncate">
									{m.id}
								</Text>
							</Box>
							{showCaps ? (
								<Box width={11}>
									<Text>
										{m.image ? <Text color={theme.vision}>img </Text> : <Text color={theme.muted}>    </Text>}
										{m.reasoning ? <Text color={theme.reasoning}>think</Text> : null}
									</Text>
								</Box>
							) : null}
							<Box width={8}>
								<Text color={theme.muted}>{formatTokens(m.context)}</Text>
							</Box>
							<Box width={9}>
								<Text color={m.outputPrice === 0 ? theme.selected : theme.muted}>
									{formatPrice(m.outputPrice)}
								</Text>
							</Box>
							<Text color={theme.muted}>{m.released}</Text>
							{isTicked && health?.[m.id]?.status === "ok" ? <Text color={theme.selected}> ✓</Text> : null}
						</Box>
					);
				})}
				{win.hiddenAfter > 0 ? <Text dimColor>  ↓ {win.hiddenAfter} more</Text> : null}
			</Box>

			{activeModel ? (
				<ModelDetailCard
					model={activeModel}
					provider={provider}
					ticked={ticked.has(activeId)}
					failingReason={isFailing(activeId) ? health?.[activeId]?.reason : undefined}
					isMissing={Boolean(plan?.missing.includes(activeId))}
					compact={compactDetail}
				/>
			) : null}
		</Screen>
	);
}

function KeyEntry(props: {
	provider: Provider;
	onCancel: () => void;
	onSaved: (message: Notice) => void;
	onOpenUrl: (url: string) => void;
	readClipboard: () => string | null;
}) {
	const theme = useTheme();
	const { provider } = props;
	const value = useRef("");
	const [length, setLength] = useState(0);
	const [checking, setChecking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [cleanedHint, setCleanedHint] = useState(false);

	const update = (next: string, cleaned = false) => {
		value.current = next;
		setLength(next.length);
		setError(null);
		setCleanedHint(cleaned);
	};

	const appendText = (raw: string, isPaste: boolean) => {
		if (isPaste || raw.length > 1) {
			const { value: cleaned, cleaned: wasCleaned } = cleanPastedKey(raw);
			update(value.current + cleaned, wasCleaned || cleanedHint);
		} else {
			update(value.current + raw.replace(/\s/g, ""), cleanedHint);
		}
	};

	const pasteClipboard = () => {
		const clip = props.readClipboard();
		if (!clip?.trim()) {
			setError("Clipboard is empty. Copy your API key first, or paste directly with Cmd+V.");
			return;
		}
		const { value: cleaned, cleaned: wasCleaned } = cleanPastedKey(clip);
		if (!cleaned) {
			setError("Clipboard didn't contain a key.");
			return;
		}
		// Replacing on Ctrl+V avoids accidentally concatenating two keys.
		update(cleaned, wasCleaned);
	};

	const submit = async () => {
		if (!value.current || checking) return;
		setChecking(true);
		const result = await verifyKey(provider, value.current);
		setChecking(false);
		if (result === "rejected") return setError(`${provider.label} rejected this key. Check it and try again.`);
		if (result === "subscription") return setError("That's a Claude subscription login, which only Anthropic's own apps may use. Use an API key instead.");
		saveKey(provider.id, value.current);
		props.onSaved(
			result === "accepted"
				? { kind: "good", text: `${provider.label} accepted your key.` }
				: { kind: "warn", text: `Key saved. ${provider.label} can't confirm keys in advance, so your first request will show whether it works.` },
		);
	};

	useInput((input, key) => {
		if (checking) return;
		if (key.escape) return props.onCancel();
		if (key.return) return void submit();
		if (key.backspace || key.delete) return update(value.current.slice(0, -1), false);
		if (key.ctrl && input === "o" && provider.keyUrl) return props.onOpenUrl(provider.keyUrl);
		if (key.ctrl && input === "v") return pasteClipboard();
		if (key.ctrl && input === "u") return update("", false);
		if (input && !key.ctrl && !key.meta) appendText(input, false);
	});
	usePaste(text => {
		if (!checking) appendText(text, true);
	});

	const footer: FooterItem[] = [
		{ key: "enter", label: "save" },
		{ key: "ctrl+v", label: "paste clipboard" },
		{ key: "ctrl+u", label: "clear" },
		...(provider.keyUrl ? [{ key: "ctrl+o", label: "open key page" }] : []),
		{ key: "esc", label: "cancel" },
	];

	return (
		<Screen title={`Add your ${provider.label} key`} busy={checking ? "Checking the key" : null} notice={error ? { kind: "bad", text: error } : null} footer={footer}>
			<Box flexDirection="column" marginTop={1}>
				{provider.keyUrl ? (
					<Text>
						Create a key at <Text color={theme.accentSoft}>{provider.keyUrl}</Text>
					</Text>
				) : null}
				{provider.envNames.length > 0 ? <Text color={theme.muted}>Expected env var: {provider.envNames.join(" or ")}</Text> : null}
				<Box marginTop={1} borderStyle="round" borderColor={error ? theme.error : theme.accentSoft} paddingX={1}>
					<Text color={theme.secondary}>Key: </Text>
					<Text color={theme.text}>{"•".repeat(Math.min(length, 60))}</Text>
					<Text color={theme.primary}>▏</Text>
					{length > 0 ? <Text color={theme.muted}> ({length} chars)</Text> : <Text color={theme.muted}> paste or type your key</Text>}
				</Box>
				{cleanedHint ? <Text color={theme.selected}>✓ Stripped quotes / Bearer / env prefix from pasted key.</Text> : null}
				<Box marginTop={1} flexDirection="column">
					<Text dimColor>Tip: Paste with Cmd+V or Ctrl+V. Quotes, "Bearer ", and KEY= prefixes are cleaned automatically.</Text>
					<Text dimColor>Saved only on this computer, in a file only your account can read.</Text>
				</Box>
			</Box>
		</Screen>
	);
}

function ImportScreen(props: { found: FoundKey[]; onCancel: () => void; onImport: (chosen: FoundKey[]) => void }) {
	const theme = useTheme();
	const cursor = useListCursor(props.found.length);
	const [chosen, setChosen] = useState(() => new Set(props.found.map(f => f.provider.id)));

	useInput((input, key) => {
		if (key.escape) return props.onCancel();
		if (key.upArrow || input === "k") return cursor.move(-1);
		if (key.downArrow || input === "j") return cursor.move(1);
		if (input === " ") {
			const id = props.found[cursor.current()]?.provider.id;
			if (!id) return;
			return setChosen(current => {
				const next = new Set(current);
				if (!next.delete(id)) next.add(id);
				return next;
			});
		}
		if (key.return) return props.onImport(props.found.filter(f => chosen.has(f.provider.id)));
	});

	return (
		<Screen
			title="Import keys"
			right={`${chosen.size} of ${props.found.length} selected`}
			footer={[
				{ key: "↑↓", label: "move" },
				{ key: "space", label: "pick" },
				{ key: "enter", label: "import" },
				{ key: "esc", label: "cancel" },
			]}
		>
			<Box marginY={1}>
				<Text>Each key is checked with its provider before it's copied in. The original stays where it is.</Text>
			</Box>
			{props.found.map((f, i) => (
				<Box key={f.provider.id}>
					<Text color={i === cursor.position ? theme.primary : undefined}>{i === cursor.position ? "› " : "  "}</Text>
					<Text color={chosen.has(f.provider.id) ? theme.selected : theme.muted}>{chosen.has(f.provider.id) ? "[x] " : "[ ] "}</Text>
					<Box width={32}>
						<Text bold={i === cursor.position} color={i === cursor.position ? theme.text : undefined}>
							{f.provider.label}
						</Text>
					</Box>
					<Text dimColor>{f.envName ? `${f.envName} from ${f.source}` : `from ${f.source}`}</Text>
				</Box>
			))}
		</Screen>
	);
}

function leftoverNote(l: Leftover) {
	const use = l.usedBy.length ? ` · used by ${l.usedBy.join(", ")}` : "";
	if (l.kind === "duplicate") return `same as ${l.replacement?.displayName}${use}`;
	if (l.kind === "similar") return `same model, different ${l.differences.join(", ")}${use}`;
	if (l.kind === "sameProvider") return l.differences.length ? `would lose its own ${l.differences.join(", ")}${use}` : `moves into droid-models${use}`;
	if (!l.removable) return `in use by ${l.usedBy.join(", ")}, so it stays`;
	return l.alsoVia ? `different provider, also here via ${l.alsoVia}` : "not managed by this app";
}

function CleanupScreen(props: { leftovers: Leftover[]; staleRefs: { setting: string; value: string }[]; onSkip: () => void; onApply: (chosen: Leftover[]) => void }) {
	const theme = useTheme();
	const { leftovers, staleRefs } = props;
	const { rows } = useWindowSize();
	const cursor = useListCursor(leftovers.length);
	const [chosen, setChosen] = useState(() => new Set(leftovers.filter(isPreTicked).map(fingerprint)));

	useInput((input, key) => {
		if (key.escape) return props.onSkip();
		if (key.upArrow || input === "k") return cursor.move(-1);
		if (key.downArrow || input === "j") return cursor.move(1);
		if (input === " ") {
			const leftover = leftovers[cursor.current()];
			if (!leftover?.removable) return;
			return setChosen(current => {
				const next = new Set(current);
				if (!next.delete(fingerprint(leftover))) next.add(fingerprint(leftover));
				return next;
			});
		}
		if (key.return) {
			const picked = leftovers.filter(l => chosen.has(fingerprint(l)));
			return picked.length > 0 ? props.onApply(picked) : props.onSkip();
		}
	});

	const win = visibleWindow(leftovers, cursor.position, Math.max(3, (rows || 24) - 9 - staleRefs.length));
	return (
		<Screen
			title="Clean up Droid's model list"
			right={`${chosen.size} selected`}
			footer={[
				{ key: "↑↓", label: "move" },
				{ key: "space", label: "pick" },
				{ key: "enter", label: "remove ticked" },
				{ key: "esc", label: "keep all" },
			]}
		>
			<Box marginY={1}>
				<Text>These models were already in Droid. Ticked ones are exact overlaps with droid-models. Unticked ones have settings of their own, so check before removing them.</Text>
			</Box>
			{win.items.map((l, i) => {
				const active = win.start + i === cursor.position;
				return (
					<Box key={`${fingerprint(l)}-${win.start + i}`}>
						<Text color={active ? theme.primary : undefined}>{active ? "› " : "  "}</Text>
						<Text color={chosen.has(fingerprint(l)) ? theme.selected : theme.muted}>{chosen.has(fingerprint(l)) ? "[x] " : "[ ] "}</Text>
						<Box width={38}>
							<Text bold={active} color={active ? theme.text : undefined} wrap="truncate">
								{String(l.entry.displayName)}
							</Text>
						</Box>
						<Text color={theme.muted} wrap="truncate">
							{leftoverNote(l)}
						</Text>
					</Box>
				);
			})}
			{win.hiddenAfter > 0 ? <Text color={theme.muted}>  ↓ {win.hiddenAfter} more</Text> : null}
			{staleRefs.map(ref => (
				<Text key={ref.setting} color={theme.warning}>
					▲ Heads up: {ref.setting} points at {ref.value}, which isn't in Droid. Change it in Droid's settings.
				</Text>
			))}
		</Screen>
	);
}

const EFFORT_OPTIONS: (string | null)[] = [null, "low", "medium", "high"];
const OUTPUT_TOKEN_OPTIONS = [16000, 32000, 64000, 128000];

function SettingsScreen(props: {
	settings: Settings;
	scheduler: Scheduler;
	onDone: (settings: Settings, changed: boolean) => void;
	onToggleSchedule: () => string | null;
	onOfferHealth: (settings: Settings) => void;
}) {
	const theme = useTheme();
	const [settings, setSettings] = useState(props.settings);
	const [scheduled, setScheduled] = useState(props.scheduler.installed());
	const [error, setError] = useState<string | null>(null);

	const step = <T,>(options: T[], current: T, delta: number): T => {
		const index = options.indexOf(current);
		return options[moveCursor(index < 0 ? 0 : index, delta, options.length)] as T;
	};
	const rows: { label: string; value: string; description: string; change: (delta: number) => void }[] = [
		{
			label: "Default reasoning",
			value: settings.reasoningEffort ?? "off",
			description: "Default reasoning effort written for reasoning-capable models in Droid.",
			change: d => setSettings(s => ({ ...s, reasoningEffort: step(EFFORT_OPTIONS, s.reasoningEffort, d) })),
		},
	];
	if (props.scheduler.supported) {
		rows.push({
			label: "Daily sync",
			value: scheduled ? "on" : "off",
			description: "Refreshes your ticked models' limits and prices at login and every morning at 09:00.",
			change: () => {
				setError(props.onToggleSchedule());
				setScheduled(props.scheduler.installed());
			},
		});
	}
	rows.push({
		label: "Health check (small cost)",
		value: settings.healthCheck ? "on" : "off",
		description: "Sends a tiny test request to ticked models and keeps broken ones out of Droid.",
		// Turning it on goes through the screen that explains the cost.
		change: () => (settings.healthCheck ? setSettings(s => ({ ...s, healthCheck: false })) : props.onOfferHealth(settings)),
	});
	rows.push({
		label: "Max output tokens cap",
		value: formatTokens(settings.maxOutputTokens),
		description: "Upper limit for maxOutputTokens on models synced into Droid (never exceeds a model's own limit).",
		change: d => setSettings(s => ({ ...s, maxOutputTokens: step(OUTPUT_TOKEN_OPTIONS, OUTPUT_TOKEN_OPTIONS.includes(s.maxOutputTokens) ? s.maxOutputTokens : 32000, d) })),
	});
	const cursor = useListCursor(rows.length);

	useInput((input, key) => {
		if (key.escape) return props.onDone(settings, JSON.stringify(settings) !== JSON.stringify(props.settings));
		if (key.upArrow || input === "k") return cursor.move(-1);
		if (key.downArrow || input === "j") return cursor.move(1);
		if (key.leftArrow || input === "h") return rows[cursor.current()]?.change(-1);
		if (key.rightArrow || input === "l" || input === " ") return rows[cursor.current()]?.change(1);
	});

	const activeRow = rows[cursor.position];

	return (
		<Screen
			title="Settings"
			notice={error ? { kind: "bad", text: error } : null}
			footer={[
				{ key: "↑↓", label: "move" },
				{ key: "←→", label: "change" },
				{ key: "esc", label: "save and go back" },
			]}
		>
			<Box flexDirection="column" marginTop={1}>
				{rows.map((row, i) => (
					<Box key={row.label}>
						<Text color={i === cursor.position ? theme.primary : undefined}>{i === cursor.position ? "› " : "  "}</Text>
						<Box width={36}>
							<Text bold={i === cursor.position} color={i === cursor.position ? theme.text : undefined}>
								{row.label}
							</Text>
						</Box>
						<Text color={i === cursor.position ? theme.accentSoft : theme.secondary}>{i === cursor.position ? `‹ ${row.value} ›` : `  ${row.value}`}</Text>
					</Box>
				))}
			</Box>
			{activeRow ? (
				<Box marginTop={1} borderStyle="round" borderColor={theme.border} paddingX={1}>
					<Text color={theme.muted}>{activeRow.description}</Text>
				</Box>
			) : null}
			<Box marginTop={1}>
				<Text dimColor>Droid's settings file: {droidSettingsPath()}</Text>
			</Box>
		</Screen>
	);
}

function OfferHealthCheck(props: { onAnswer: (yes: boolean) => void }) {
	const theme = useTheme();
	useInput(input => {
		if (input === "y") props.onAnswer(true);
		if (input === "n") props.onAnswer(false);
	});
	return (
		<Screen
			title="Check that models really work?"
			footer={[
				{ key: "y", label: "turn on" },
				{ key: "n", label: "leave off" },
			]}
		>
			<Box flexDirection="column" marginTop={1}>
				<Text>Some providers list models that are down, or that can't work with Droid. With this on, droid-models sends each model you tick a tiny real request and keeps failing ones out of Droid.</Text>
				<Box marginTop={1} borderStyle="round" borderColor={theme.warning} paddingX={1}>
					<Text color={theme.warning}>This uses your API keys, so it costs a little on your provider bills: usually under 1 cent per model.</Text>
				</Box>
				<Box marginTop={1}>
					<Text dimColor>New models are checked once, working ones about once a week, and failing ones at each sync. A retry or image test can add up to two more requests for a model. It stays off unless you turn it on, and you can change this any time in Settings.</Text>
				</Box>
			</Box>
		</Screen>
	);
}

function OfferSchedule(props: { onAnswer: (yes: boolean) => void }) {
	useInput(input => {
		if (input === "y") props.onAnswer(true);
		if (input === "n") props.onAnswer(false);
	});
	return (
		<Screen
			title="Stay up to date?"
			footer={[
				{ key: "y", label: "yes" },
				{ key: "n", label: "no" },
			]}
		>
			<Box flexDirection="column" marginTop={1}>
				<Text>droid-models can refresh your ticked models' limits and prices at login and each morning. It never adds or removes models by itself.</Text>
				<Box marginTop={1}>
					<Text dimColor>You can change this any time in Settings.</Text>
				</Box>
			</Box>
		</Screen>
	);
}

export function App({
	builtin = PROVIDERS,
	scheduler = launchdScheduler,
	openUrl = openInBrowser,
	readClipboard = readSystemClipboard,
}: {
	builtin?: Provider[];
	scheduler?: Scheduler;
	openUrl?: (url: string) => void;
	readClipboard?: () => string | null;
}) {
	const { exit } = useApp();
	const [view, setView] = useState<View>({ name: "home" });
	const [snapshot, setSnapshot] = useState(() => loadSnapshot(builtin));
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<Notice | null>(null);
	const setupPending = useRef(false);
	const planCache = useRef(new Map<string, Plan>());
	const [found, setFound] = useState<FoundKey[]>([]);
	const storedProviders = Object.keys(snapshot.keys).join();

	// Only offer keys that still work, so nobody is asked about a dead one. Each key goes only to its own provider.
	// biome-ignore lint: rerun only when the set of saved keys changes.
	useEffect(() => {
		let current = true;
		(async () => {
			const fresh = loadSnapshot(builtin);
			const remembered = new Set(fresh.state.rejectedImports);
			const candidates = findKeys(fresh.providers, fresh.keys, fresh.droidEntries).filter(f => !remembered.has(importFingerprint(f)));
			const checks = await Promise.all(candidates.map(async f => ({ f, result: await verifyKey(f.provider, f.key) })));
			if (!current) return;
			const dead = checks.filter(c => c.result === "rejected" || c.result === "subscription").map(c => importFingerprint(c.f));
			if (dead.length > 0) {
				updateState(state => ({ ...state, rejectedImports: [...new Set([...state.rejectedImports, ...dead])] }));
			}
			setFound(checks.filter(c => c.result === "accepted" || c.result === "unverified").map(c => c.f));
		})();
		return () => {
			current = false;
		};
	}, [storedProviders]);

	const refresh = () => setSnapshot(loadSnapshot(builtin));

	// Returns a sentence about the result, for callers to combine with their own news.
	const sync = async (): Promise<Notice> => {
		setBusy("Updating Droid's models");
		const result = await runSync({ providers: () => loadSnapshot(builtin).providers });
		setBusy(null);
		refresh();
		if (result.problem) return { kind: "bad", text: result.problem };
		const rejected = result.plans.filter(p => p.keyRejected).map(p => p.provider.label);
		if (rejected.length > 0) return { kind: "bad", text: `Rejected key: ${rejected.join(", ")}. Open the provider to replace it.` };
		const changes = [result.added.length ? `${result.added.length} added` : "", result.removed.length ? `${result.removed.length} removed` : ""].filter(Boolean).join(", ");
		const summary = changes ? `Droid's models updated: ${changes}.` : "Droid's models are up to date.";
		const checks = result.checked > 0 ? ` Checked ${plural(result.checked, "model")}${result.failing.length ? `, ${result.failing.length} failing and kept out of Droid` : ""}.` : "";
		const outages = result.outages.length ? ` Every model failed on ${result.outages.join(", ")}, so those weren't changed.` : "";
		return { kind: result.failing.length || result.outages.length ? "warn" : "good", text: `${summary}${checks}${outages}` };
	};

	const afterFirstKey = () => {
		const state = readState();
		if (!scheduler.supported || scheduler.installed() || state.scheduleAsked) return false;
		updateState(s => ({ ...s, scheduleAsked: true }));
		setView({ name: "offerSchedule" });
		return true;
	};

	const offerNextStep = () => {
		const state = readState();
		if (state.healthAsked) return afterFirstKey();
		updateState(s => ({ ...s, healthAsked: true }));
		setView({ name: "offerHealth", duringSetup: true });
	};

	// The steps after adding a key: clear up any overlap, then the opt-in health check, then daily sync.
	const continueSetup = () => {
		if (leftoversToReview(loadSnapshot(builtin)).length > 0) {
			setView({ name: "cleanup" });
			return;
		}
		offerNextStep();
	};

	const keepLeftovers = () => {
		const fresh = loadSnapshot(builtin);
		updateState(state => ({ ...state, keptLeftovers: [...new Set([...state.keptLeftovers, ...fresh.leftovers.map(fingerprint)])] }));
		refresh();
		setView({ name: "home" });
		offerNextStep();
	};

	const cleanUp = async (chosen: Leftover[]) => {
		setView({ name: "home" });
		setBusy("Cleaning up");
		const newTicks = selectModels(chosen);
		const providers = loadSnapshot(builtin).providers;
		if (chosen.some(l => l.kind === "sameProvider")) await runSync({ providers: () => loadSnapshot(builtin).providers });
		let message: Notice;
		try {
			const result = finishCleanup(chosen, providers, readKeys(), newTicks);
			const kept = result.kept.length ? ` Kept, because the provider doesn't list it: ${result.kept.join(", ")}.` : "";
			const backup = result.backup ? ` Backup: ${result.backup.split("/").pop()}.` : "";
			message = { kind: result.kept.length ? "warn" : "good", text: `Removed ${plural(result.removed.length, "older model")}.${backup}${kept}` };
		} catch {
			message = { kind: "bad", text: "Droid's settings file isn't plain JSON, so it wasn't changed." };
		}
		// Whatever is still listed was reviewed, so setup shouldn't ask about it again.
		const fresh = loadSnapshot(builtin);
		updateState(state => ({ ...state, keptLeftovers: [...new Set([...state.keptLeftovers, ...fresh.leftovers.map(fingerprint)])] }));
		setBusy(null);
		refresh();
		setNotice(message);
		offerNextStep();
	};

	const importKeys = async (chosen: FoundKey[]) => {
		setView({ name: "home" });
		setBusy("Checking keys");
		const checks = await Promise.all(chosen.map(async f => ({ f, result: await verifyKey(f.provider, f.key) })));
		const usable = checks.filter(c => c.result === "accepted" || c.result === "unverified");
		for (const { f } of usable) saveKey(f.provider.id, f.key);
		const rejected = checks.filter(c => !usable.includes(c));
		if (rejected.length > 0) {
			updateState(state => ({ ...state, rejectedImports: [...new Set([...state.rejectedImports, ...rejected.map(c => importFingerprint(c.f))])] }));
		}
		const failed = rejected.map(c => c.f.provider.label);
		const synced = await sync();
		const failure = failed.length ? ` Not imported, because the provider rejected the key: ${failed.join(", ")}.` : "";
		setNotice(synced.kind === "bad" ? synced : { kind: failed.length ? "warn" : "good", text: `Imported ${plural(usable.length, "key")}. Open a provider to tick the models you want.${failure}` });
		if (usable.length > 0) continueSetup();
	};

	const theme = snapshot.droidTheme === "factory-light" ? FACTORY_LIGHT : FACTORY_DARK;
	const current = view.name === "provider" || view.name === "key" ? snapshot.providers.find(p => p.id === view.id) : undefined;

	const screen = (() => {
	if (view.name === "provider" && current) {
		return (
			<ProviderScreen
				key={current.id}
				provider={current}
				snapshot={snapshot}
				cachedPlan={planCache.current.get(`${current.id}:${snapshot.keys[current.id] ?? ""}`)}
				onPlanLoaded={(cacheKey, loaded) => planCache.current.set(cacheKey, loaded)}
				onNotice={setNotice}
				notice={notice}
				busy={busy}
				onOpenUrl={openUrl}
				onSyncNow={async () => {
					setNotice(await sync());
				}}
				onAddKey={() => {
					setNotice(null);
					setView({ name: "key", id: current.id, returnTo: "provider" });
				}}
				onRemoveKey={() => {
					removeKey(current.id);
					removeFromDroid(current);
					refresh();
					setNotice({ kind: "good", text: `Removed ${current.label}'s key and its models from Droid.` });
					setView({ name: "home" });
				}}
				onToggle={modelId => {
					// Read fresh so quick toggles build on each other.
					updateSettings(settings => toggleModel(settings, current, modelId));
					refresh();
				}}
				onBack={async changed => {
					setNotice(null);
					setView({ name: "home" });
					if (changed && snapshot.keys[current.id]) setNotice(await sync());
					// Setup's remaining steps wait until the user has had the chance to tick models.
					if (setupPending.current) {
						setupPending.current = false;
						continueSetup();
					}
				}}
			/>
		);
	}
	if (view.name === "key" && current) {
		return (
			<KeyEntry
				provider={current}
				onOpenUrl={openUrl}
				readClipboard={readClipboard}
				onCancel={() => setView(view.returnTo === "home" ? { name: "home" } : { name: "provider", id: current.id })}
				onSaved={async message => {
					refresh();
					setupPending.current = true;
					setView({ name: "provider", id: current.id });
					const synced = await sync();
					setNotice(synced.kind === "bad" ? synced : { kind: message.kind, text: `${message.text} Tick the models you want with Space, then press Esc.` });
				}}
			/>
		);
	}
	if (view.name === "import") {
		return <ImportScreen found={found} onCancel={() => setView({ name: "home" })} onImport={chosen => void importKeys(chosen)} />;
	}
	if (view.name === "settings") {
		return (
			<SettingsScreen
				settings={snapshot.settings}
				scheduler={scheduler}
				onToggleSchedule={() => {
					if (scheduler.installed()) {
						scheduler.remove();
						return null;
					}
					return scheduler.install();
				}}
				onOfferHealth={settings => {
					writeSettings(settings);
					refresh();
					setView({ name: "offerHealth", duringSetup: false });
				}}
				onDone={(settings, changed) => {
					setView({ name: "home" });
					if (!changed) return;
					writeSettings(settings);
					refresh();
					void sync().then(setNotice);
				}}
			/>
		);
	}
	if (view.name === "cleanup") {
		return <CleanupScreen leftovers={snapshot.leftovers} staleRefs={snapshot.staleRefs} onSkip={keepLeftovers} onApply={chosen => void cleanUp(chosen)} />;
	}
	if (view.name === "offerHealth") {
		return (
			<OfferHealthCheck
				onAnswer={yes => {
					updateState(s => ({ ...s, healthAsked: true }));
					setView({ name: "home" });
					if (yes) {
						updateSettings(s => ({ ...s, healthCheck: true }));
						refresh();
						void sync().then(setNotice);
					}
					if (view.duringSetup) afterFirstKey();
				}}
			/>
		);
	}
	if (view.name === "offerSchedule") {
		return (
			<OfferSchedule
				onAnswer={yes => {
					const problem = yes ? scheduler.install() : null;
					if (problem) setNotice({ kind: "bad", text: `Couldn't turn on daily sync: ${problem}` });
					else if (yes) setNotice({ kind: "good", text: "Daily sync is on." });
					setView({ name: "home" });
				}}
			/>
		);
	}
	return (
		<Home
			snapshot={snapshot}
			found={found.length}
			notice={notice}
			busy={busy}
			onOpen={id => {
				setNotice(null);
				setView({ name: "provider", id });
			}}
			onAddKey={id => {
				setNotice(null);
				setView({ name: "key", id, returnTo: "home" });
			}}
			onOpenUrl={openUrl}
			onRefresh={async () => {
				setBusy("Refreshing catalog");
				planCache.current.clear();
				const md = await fetchModelsDev(loadSnapshot(builtin).settings, true);
				setBusy(null);
				refresh();
				setNotice(md ? { kind: "good", text: "Refreshed models.dev catalog. Open any provider to see the latest models." } : { kind: "bad", text: "models.dev is unavailable right now." });
			}}
			onSync={() => void sync().then(setNotice)}
			onImport={() => setView({ name: "import" })}
			onCleanup={() => setView({ name: "cleanup" })}
			onSettings={() => setView({ name: "settings" })}
			onQuit={exit}
		/>
	);
	})();

	return <ThemeContext.Provider value={theme}>{screen}</ThemeContext.Provider>;
}

export async function startApp() {
	const instance = render(<App />, { alternateScreen: true });
	await instance.waitUntilExit();
}
