import { useEffect, useMemo, useRef, useState } from "react";
import { ActionIcon, Alert, Button, Select, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { IconPlus, IconTrash } from "@tabler/icons-react";
import { SETTINGS } from "../constants";
import useLocalStorage from "../hooks/use-localstorage";
import { highlightBlockInspection, parseBlockKeywords, type BlockInspection, type ElementBlockRule } from "../utils/element-blocking";
import type { PickPageAttachment } from "../utils/page-attachment";
import { browser } from "wxt/browser";
import { sendMessage } from "../utils/messaging";
import { newChatId } from "../utils/chat-history";
import { blockDayKey, recentBlockDays, type BlockRuleStats, type BlockStats } from "../utils/block-stats";
import { bindRegexBlockPage } from "../utils/current-page";
import { validateBlockSelector, validateRegexBlock, type RegexBlockFields, type RegexBlockChange, type RegexBlockRule } from "../utils/regex-blocking";

const modes = [
  { value: "preview", label: "Preview" },
  { value: "hide", label: "Hide" },
  { value: "off", label: "Off" },
];

const formatDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const formatCount = new Intl.NumberFormat();

function RuleCounts({ stats, days }: { stats?: BlockRuleStats; days: Date[] }) {
  const daily = days.map((date) => ({ date, key: blockDayKey(date), count: stats?.daily[blockDayKey(date)] ?? 0 }));
  const recent = daily.reduce((sum, { count }) => sum + count, 0);
  return <details className="rounded border border-neutral-200 px-2 py-1.5 text-xs">
    <summary className="cursor-pointer">
      <span className="font-medium">Blocked:</span> {formatCount.format(daily[0].count)} today · {formatCount.format(recent)} last 30 days · {formatCount.format(stats?.total ?? 0)} all time
    </summary>
    <div className="mt-2 max-h-52 overflow-y-auto">
      <table className="w-full text-start tabular-nums" aria-label="Daily blocked elements for the last 30 days">
        <thead><tr><th scope="col" className="text-start">Date</th><th scope="col" className="text-end">Blocked</th></tr></thead>
        <tbody>{daily.map(({ date, key, count }, index) => <tr key={key}>
          <td className="py-0.5"><time dateTime={key}>{formatDay.format(date)}{index === 0 && " (Today)"}</time></td>
          <td className="text-end">{formatCount.format(count)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}

export function BlockListSettings({ pick }: { pick: PickPageAttachment }) {
  const [rules, setRules, storageError] = useLocalStorage<ElementBlockRule[]>(SETTINGS.ELEMENT_BLOCK_RULES, []);
  const [regexRules, , regexStorageError] = useLocalStorage<RegexBlockRule[]>(SETTINGS.REGEX_BLOCK_RULES, [], false);
  const [stats, , statsError] = useLocalStorage<BlockStats>(SETTINGS.ELEMENT_BLOCK_STATS, {}, false);
  const [today, setToday] = useState(() => blockDayKey(new Date()));
  const days = useMemo(() => recentBlockDays(), [today]);
  useEffect(() => {
    const timer = window.setInterval(() => setToday(blockDayKey(new Date())), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const [picking, setPicking] = useState<"parent" | "markers">();
  const [error, setError] = useState<string>();
  const [editingKeywords, setEditingKeywords] = useState<{ ruleId: string; input: string }>();
  const [regexDraft, setRegexDraft] = useState<{ id?: string; host: string; fields: RegexBlockFields }>();
  const [savingRegex, setSavingRegex] = useState(false);
  const selection = useRef<AbortController | null>(null);
  const activeInspection = useRef<{ token: string; clear?: () => void } | null>(null);
  const stopInspection = () => {
    const current = activeInspection.current;
    activeInspection.current = null;
    current?.clear?.();
  };
  useEffect(() => {
    window.addEventListener("blur", stopInspection);
    return () => {
      window.removeEventListener("blur", stopInspection);
      stopInspection();
      selection.current?.abort();
    };
  }, []);

  async function inspect(rule: ElementBlockRule | RegexBlockRule, target: BlockInspection, inPage: boolean) {
    stopInspection();
    const token = newChatId();
    const current: NonNullable<typeof activeInspection.current> = { token };
    activeInspection.current = current;
    if (inPage) {
      current.clear = highlightBlockInspection(rule, target);
      return;
    }
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (tab?.id == null || activeInspection.current !== current) return;
      const destination = { tabId: tab.id, frameId: 0 };
      current.clear = () => { void sendMessage("inspectBlockRule", { token }, destination).catch(() => {}); };
      await sendMessage("inspectBlockRule", { token, target }, destination);
    } catch { /* A closed tab or restricted page cannot be inspected. */ }
  }

  function inspectionHandlers(rule: ElementBlockRule | RegexBlockRule, part: Omit<BlockInspection, "ruleId"> = {}) {
    const start = (event: React.SyntheticEvent<HTMLButtonElement>) => {
      void inspect(rule, { ruleId: rule.id, ...part }, event.currentTarget.getRootNode() instanceof ShadowRoot);
    };
    return { onPointerEnter: start, onPointerLeave: stopInspection, onFocus: start, onBlur: stopInspection };
  }

  async function newRegexRule(inPage: boolean) {
    setError(undefined);
    try {
      const { url } = await bindRegexBlockPage(!inPage);
      const page = new URL(url);
      if (!/^https?:$/.test(page.protocol)) throw new Error("Open a website to create a regex rule.");
      setRegexDraft({ host: page.hostname, fields: { title: "", selector: "", markerSelector: "", pattern: "", flags: "", mode: "preview" } });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not find the current site.");
    }
  }

  async function pickRegexSelector(marker: boolean) {
    if (!regexDraft || selection.current) return;
    const { host, fields } = regexDraft;
    const controller = new AbortController();
    selection.current = controller;
    setPicking(marker ? "markers" : "parent");
    setError(undefined);
    try {
      const area = await pick(controller.signal, marker
        ? { markerParent: { host, selector: validateBlockSelector(fields.selector, "Parent selector", document) }, singleMarker: true }
        : "block");
      if (!area || controller.signal.aborted) return;
      if (area.pageHost !== host) throw new Error(`Open ${host} to select an element for this rule.`);
      const selector = marker ? area.blockMarkers?.[0]?.path : area.selector;
      if (!selector) throw new Error("No selector was returned.");
      setRegexDraft((draft) => draft && { ...draft, fields: { ...draft.fields, [marker ? "markerSelector" : "selector"]: selector } });
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not select an element.");
    } finally {
      selection.current = null;
      setPicking(undefined);
    }
  }

  async function saveRegexChange(host: string, change: RegexBlockChange, closeEditor = false) {
    setError(undefined);
    setSavingRegex(true);
    stopInspection();
    try {
      await sendMessage("changeRegexBlockRule", { host, change });
      if (closeEditor) setRegexDraft(undefined);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the regex rule.");
    } finally {
      setSavingRegex(false);
    }
  }

  async function pickArea(existing?: ElementBlockRule, markersOnly = false) {
    if (selection.current) return;
    stopInspection();
    const controller = new AbortController();
    selection.current = controller;
    setPicking(markersOnly ? "markers" : "parent");
    setError(undefined);
    try {
      const area = await pick(controller.signal, markersOnly && existing
        ? { markerParent: { host: existing.host, selector: existing.selector } }
        : "block");
      if (!area || controller.signal.aborted) return;
      const { id, pageHost: host, selector, label, blockMarkers } = area;
      if (!host || !selector) throw new Error("No area rule was returned. Refresh the page and try again.");
      if (existing && host !== existing.host) throw new Error(`Open ${existing.host} to reselect this rule.`);
      if (markersOnly && existing) {
        if (!blockMarkers?.length || selector !== existing.selector) throw new Error("No markers were returned for this parent.");
        setRules((items) => items.map((item) => {
          if (item.id !== existing.id) return item;
          const merged = new Map((item.markers ?? []).map((marker) => [JSON.stringify(marker), marker]));
          for (const marker of blockMarkers) {
            if (merged.size < 8) merged.set(JSON.stringify(marker), marker);
          }
          return { ...item, markers: [...merged.values()], mode: "preview" };
        }));
        return;
      }
      const markers = existing?.markers;
      const markerKey = (values: ElementBlockRule["markers"]) => (values ?? []).map((value) => JSON.stringify(value)).sort().join("\n");
      const keywords = existing?.keywords;
      const keywordKey = (values?: string[]) => [...(values ?? [])].sort().join("\n");
      setRules((items) => {
        const isDuplicate = (item: ElementBlockRule) => item.host === host && item.selector === selector &&
          markerKey(item.markers) === markerKey(markers) && keywordKey(item.keywords) === keywordKey(keywords);
        const ruleId = existing?.id ?? items.find(isDuplicate)?.id ?? id;
        return [...items.filter((item) => item.id !== ruleId && !isDuplicate(item)),
          { id: ruleId, host, selector, markers, keywords, label, mode: "preview" }];
      });
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not select an area.");
    } finally {
      selection.current = null;
      setPicking(undefined);
    }
  }

  return <Stack gap="sm">
    <Text size="sm" c="dimmed">Preview shows parent candidates with a dashed amber outline and full matches in purple. A marker is a clue inside the parent, such as an “Ad” badge. Hover over a saved path below to see what it matches.</Text>
    {picking
      ? <Button variant="default" onClick={() => selection.current?.abort()}>Cancel area selection</Button>
      : <div className="flex flex-wrap gap-2">
        <Button leftSection={<IconPlus size={15} />} onClick={() => void pickArea()}>Select parent area</Button>
        <Button variant="light" leftSection={<IconPlus size={15} />} disabled={!!regexDraft || savingRegex} onClick={(event) => {
          void newRegexRule(event.currentTarget.getRootNode() instanceof ShadowRoot);
        }}>Add regex rule</Button>
      </div>}
    {picking && <Text size="xs" role="status">{picking === "parent"
      ? "Select the parent area on the page, then click Save parent. You can add markers separately."
       : regexDraft
         ? "Pick one element inside the parent, then click Save marker."
         : "Click identifying elements inside a matching parent, then click Save markers. The saved parent stays unchanged."}</Text>}
    {error && <Alert color="red" role="alert">{error}</Alert>}
    {storageError && <Alert color="red" role="alert">Could not {storageError.operation === "read" ? "load" : "save"} the block list.</Alert>}
    {regexStorageError && <Alert color="red" role="alert">Could not load regex block rules.</Alert>}
    {statsError && <Alert color="red" role="alert">Could not load Block List counts.</Alert>}
    {regexDraft && <form onSubmit={(event) => {
      event.preventDefault();
      if (picking || savingRegex) return;
      try {
        const fields = validateRegexBlock({ ...regexDraft.fields, mode: "preview" }, document);
        void saveRegexChange(regexDraft.host, regexDraft.id
          ? { action: "update", id: regexDraft.id, fields }
          : { action: "create", fields }, true);
      } catch (error) {
        setError(error instanceof Error ? error.message : "Invalid regex rule.");
      }
    }}>
      <Stack gap="xs" className="min-w-0 rounded border border-neutral-200 p-2">
        <Text size="sm" fw={500}>{regexDraft.id ? "Edit regex rule" : "New regex rule"} · {regexDraft.host}</Text>
        {([
          ["title", "Title", 100, ""],
          ["selector", "Parent selector", 512, "article.card"],
          ["markerSelector", "Inside marker selector", 512, ":scope > .badge"],
          ["pattern", "Regex pattern", 512, "^Sponsored(?: post)?$"],
          ["flags", "Flags (optional)", 3, "i"],
        ] as const).map(([field, label, maxLength, placeholder]) => <div key={field} className="min-w-0">
          <TextInput size="xs" label={label} maxLength={maxLength} placeholder={placeholder} required={field !== "flags"}
            description={field === "pattern" ? "RE2 syntax without / delimiters. Matches marker text, not the entire parent." : undefined}
            disabled={savingRegex || !!picking} value={regexDraft.fields[field]} onChange={(event) => {
              const value = event.currentTarget.value;
              setRegexDraft({ ...regexDraft, fields: { ...regexDraft.fields, [field]: value } });
            }} />
          {(field === "selector" || field === "markerSelector") && <Button size="compact-xs" variant="subtle"
            disabled={savingRegex || !!picking || (field === "markerSelector" && !regexDraft.fields.selector.trim())}
            onClick={() => void pickRegexSelector(field === "markerSelector")}>{field === "selector" ? "Pick parent" : "Pick inside marker"}</Button>}
        </div>)}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="compact-xs" disabled={!!picking} loading={savingRegex}>Save and preview</Button>
          <Button size="compact-xs" variant="default" disabled={!!picking || savingRegex} onClick={() => { setRegexDraft(undefined); setError(undefined); }}>Cancel</Button>
        </div>
      </Stack>
    </form>}
    {regexRules.map((rule) => <div key={rule.id} className="min-w-0 space-y-2 rounded border border-neutral-200 p-2">
      <div className="flex items-start justify-between gap-2">
        <Text size="sm" fw={500} className="break-all">{rule.host} · {rule.title}</Text>
        <ActionIcon color="red" variant="subtle" aria-label={`Delete regex rule ${rule.title}`} disabled={savingRegex || regexDraft?.id === rule.id}
          onClick={() => void saveRegexChange(rule.host, { action: "delete", id: rule.id })}><IconTrash size={16} /></ActionIcon>
      </div>
      <button type="button" className="block break-all text-left text-xs" title="Highlight parent candidates in amber" {...inspectionHandlers(rule)}>
        <span className="block font-medium">Parent selector</span><code>{rule.selector}</code>
      </button>
      <button type="button" className="block break-all text-left text-xs" title="Highlight matching markers in cyan" {...inspectionHandlers(rule, { regexMarker: true })}>
        <span className="block font-medium">Inside marker selector</span><code>{rule.markerSelector}</code>
      </button>
      <Text size="xs" className="break-all">Regex · <code>/{rule.pattern}/{rule.flags}</code></Text>
      {!statsError && <RuleCounts stats={stats[rule.id]} days={days} />}
      <Button size="compact-xs" variant="subtle" disabled={!!picking || savingRegex || !!regexDraft} onClick={() => {
        setError(undefined);
        setRegexDraft({ id: rule.id, host: rule.host, fields: rule });
      }}>Edit regex rule</Button>
      <Select size="xs" aria-label={`Mode for ${rule.title} on ${rule.host}`} data={modes} value={rule.mode}
        disabled={savingRegex || regexDraft?.id === rule.id} allowDeselect={false} comboboxProps={{ withinPortal: false }} onChange={(mode) => {
          if (mode === "preview" || mode === "hide" || mode === "off") void saveRegexChange(rule.host, { action: "update", id: rule.id, fields: { mode } });
        }} />
    </div>)}
    {rules.map((rule) => <div key={rule.id} className="min-w-0 space-y-2 rounded border border-neutral-200 p-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Text size="sm" fw={500}>{rule.host} · {rule.label}</Text>
          <button type="button" className="block text-left text-xs break-all" title="Highlight parent candidates in amber" {...inspectionHandlers(rule)}>
            <span className="block font-medium">Parent path</span><code>{rule.selector}</code>
          </button>
        </div>
        <ActionIcon color="red" variant="subtle" aria-label={`Delete ${rule.label} rule on ${rule.host}`}
          onClick={() => setRules((items) => items.filter(({ id }) => id !== rule.id))}><IconTrash size={16} /></ActionIcon>
      </div>
      {!statsError && <RuleCounts stats={stats[rule.id]} days={days} />}
      {!!rule.markers?.length && <ul aria-label="Required element markers" className="space-y-1">
        {rule.markers.map(({ selector, text, path }, index) => <li key={JSON.stringify([selector, text, path, index])} className="flex items-start gap-2">
          <button type="button" className="min-w-0 flex-1 break-all text-left text-xs" title="Highlight this marker in cyan" {...inspectionHandlers(rule, { markerIndex: index })}>
            <span className="block font-medium">Marker {index + 1}{text && ` · “${text}”`}</span>
            {path ? <code>{path}</code> : selector !== "*" ? <code>{selector}</code> : <span>Text match · reselect to record its path</span>}
          </button>
          <ActionIcon color="red" variant="subtle" size="sm" aria-label={`Remove marker ${index + 1}`} onClick={() => {
            stopInspection();
            setRules((items) => items.map((item) => item.id === rule.id ? { ...item, markers: item.markers?.filter((_, i) => i !== index), mode: "preview" } : item));
          }}><IconTrash size={14} /></ActionIcon>
        </li>)}
      </ul>}
      {!!rule.keywords?.length && <ul aria-label="Required keyword markers" className="space-y-1">
        {rule.keywords.map((keyword, index) => <li key={keyword} className="flex items-start gap-2">
          <button type="button" className="min-w-0 flex-1 break-words text-left text-xs" title="Highlight this keyword in green" {...inspectionHandlers(rule, { keywordIndex: index })}>Keyword · “{keyword}”</button>
          <ActionIcon color="red" variant="subtle" size="sm" aria-label={`Remove keyword ${keyword}`} onClick={() => {
            stopInspection();
            setRules((items) => items.map((item) => item.id === rule.id ? { ...item, keywords: item.keywords?.filter((_, i) => i !== index), mode: "preview" } : item));
          }}><IconTrash size={14} /></ActionIcon>
        </li>)}
      </ul>}
      {editingKeywords?.ruleId === rule.id ? <Stack gap="xs">
        <Textarea label="Keyword markers" description="One word or phrase per line. All must appear in the area, regardless of case." autosize minRows={2} maxRows={6}
          maxLength={2000} value={editingKeywords.input} onChange={(event) => setEditingKeywords({ ruleId: rule.id, input: event.currentTarget.value })} />
        <div className="flex flex-wrap gap-2">
          <Button size="compact-xs" onClick={() => {
            const keywords = parseBlockKeywords(editingKeywords.input);
            setRules((items) => items.map((item) => item.id === rule.id ? { ...item, keywords, mode: "preview" } : item));
            setEditingKeywords(undefined);
          }}>Save and preview</Button>
          <Button size="compact-xs" variant="default" onClick={() => setEditingKeywords(undefined)}>Cancel</Button>
        </div>
      </Stack> : <Button size="compact-xs" variant="subtle" disabled={!!picking} onClick={() => setEditingKeywords({ ruleId: rule.id, input: (rule.keywords ?? []).join("\n") })}>
        {rule.keywords?.length ? "Edit keyword markers" : "Add keyword markers"}
      </Button>}
      <div className="flex flex-wrap gap-2">
        <Button size="compact-xs" variant="subtle" disabled={!!picking || rule.mode === "hide"} onClick={() => void pickArea(rule)}>Reselect parent</Button>
        <Button size="compact-xs" variant="subtle" disabled={!!picking || rule.mode === "hide" || (rule.markers?.length ?? 0) >= 8} onClick={() => void pickArea(rule, true)}>Add element markers</Button>
      </div>
      {rule.mode === "hide" && <Text size="xs" c="dimmed">Switch to Preview to select a parent or add markers.</Text>}
      <Select size="xs" aria-label={`Mode for ${rule.label} on ${rule.host}`} data={modes} value={rule.mode}
        allowDeselect={false} comboboxProps={{ withinPortal: false }} onChange={(mode) => {
          if (mode === "preview" || mode === "hide" || mode === "off") {
            setRules((items) => items.map((item) => item.id === rule.id ? { ...item, mode } : item));
          }
        }} />
    </div>)}
  </Stack>;
}
