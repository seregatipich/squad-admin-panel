'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { use, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  EmptyState,
  InlineBanner,
  PageContainer,
  SegmentedControl,
} from '@/components/ui';
import { ApiError, apiFetch, apiSend } from '@/lib/api';
import { hasPermission, useMe } from '@/lib/me-context';
import { BlameView } from './ConfigBlameView';
import { EditorView } from './ConfigEditorView';
import { HistoryView } from './ConfigHistoryView';
import { ConfigsUnavailableNotice } from './ConfigsUnavailableNotice';
import {
  type Confirmation,
  confirmationText,
  decodeFile,
  describeConfigError,
  describeWriteResult,
  encodeFile,
  type FileFormat,
  gameWrittenBlockedReason,
  PANEL_MANAGED_FILE,
  PLAIN_FORMAT,
  RESET_EXCLUDED_FILES,
  TABS,
  type Tab,
  UNSAVED_EDITS_WARNING,
  type WriteResult,
  writeBlockedReason,
} from './config-model';
import { type DriftItem, DriftPanel } from './DriftPanel';
import { BEHAVIOR_BADGE, FileList } from './FileList';
import { ManagedFileBanners } from './ManagedFileBanners';
import { managedSegmentLineRange } from './managed-segment';
import { NoSnapshotNotice, SnapshotBanner } from './SnapshotNotice';
import { useConfigDrift } from './useConfigDrift';
import { useConfigFiles } from './useConfigFiles';
import { useConfigHistory } from './useConfigHistory';
import { useExternalChangeWatch } from './useExternalChangeWatch';
import { useManagedSegmentGuard } from './useManagedSegmentGuard';

/** Drift markers of a read-only server: there is no disk to drift from. */
const NO_DRIFT: DriftItem[] = [];

/** Ширина, на которой список файлов и редактор стоят друг под другом (ниже `lg`). */
const STACKED_LAYOUT = '(max-width: 1023px)';
/** Действия пользователя, после которых автодокрутка к редактору прекращается. */
const USER_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown'] as const;
export default function ConfigsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('editor');
  // `content` and `serverContent` are editor text: no BOM, one EOL (see
  // `decodeFile`). What is on disk is `encodeFile(text, format)`; `format`
  // remembers the BOM and EOL that Monaco's model cannot hold.
  const [content, setContent] = useState<string>('');
  const [serverContent, setServerContent] = useState<string>('');
  // The saved text the editor compares against. @monaco-editor/react applies a new value to a
  // read-only editor with setValue and reports it through the change listener it subscribed on
  // the previous render, whose closure still holds the old saved text; after a restore that made
  // the freshly loaded file look edited. A layout effect runs before the editor's passive effects,
  // so the listener always reads the current saved text from here.
  const serverContentRef = useRef(serverContent);
  useLayoutEffect(() => {
    serverContentRef.current = serverContent;
  }, [serverContent]);
  const [format, setFormat] = useState<FileFormat>(PLAIN_FORMAT);
  const [mixedEolAcknowledged, setMixedEolAcknowledged] = useState(false);
  const [dirty, setDirty] = useState(false);
  // `loading` hides the previous file's text while the next one is fetched;
  // `failed` keeps it hidden, so a file that could not be read is never shown
  // (or edited) under the content of the file opened before it.
  const [fileStatus, setFileStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  // A config file opens read-only: these files run a live game server. Editing is armed
  // explicitly, per file, and disarms again on save or discard.
  const [editing, setEditing] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // A write that landed but did not reach the game (RCON reload failed): shown apart from the
  // success message, in a warning tone, and cleared with it.
  const [warning, setWarning] = useState<string | null>(null);
  // The open file is not on disk (404 file_not_found): the editor starts empty and Save creates it.
  const [missing, setMissing] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);

  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [serverSha, setServerSha] = useState<string | null>(null);
  const [externalChange, setExternalChange] = useState<{ sha: string; content: string } | null>(
    null,
  );
  // The last Save was refused because the file changed on disk. The editor then
  // keeps the operator's text on the OLD base, so a second Save cannot pass the
  // base check until they pick a version explicitly.
  const [saveRejected, setSaveRejected] = useState(false);
  const dirtyRef = useRef(false);
  const contentRef = useRef('');
  const selectedRef = useRef<string | null>(null);
  const serverShaRef = useRef<string | null>(null);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  useEffect(() => {
    contentRef.current = content;
  }, [content]);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  useEffect(() => {
    serverShaRef.current = serverSha;
  }, [serverSha]);

  // Reload, tab close and a typed-in URL drop the editor's text; the browser
  // asks before leaving only while there is something to lose. In-app links
  // are not intercepted: the App Router has no navigation guard and no page
  // here implements one.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // The App Router has no navigation guard, so an in-app link (the section tabs, the sidebar)
  // would drop unsaved edits without a word. While there are edits, a same-origin link click is
  // caught in the capture phase, before Next's <Link> handler, and turned into a confirmation;
  // «Уйти» then navigates with the router. Links that open elsewhere (new tab, download,
  // another origin) are left to the browser and `beforeunload`.
  const router = useRouter();
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if ((anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setConfirmation({ kind: 'leave-page', href: `${url.pathname}${url.search}${url.hash}` });
    };
    document.addEventListener('click', guard, true);
    return () => document.removeEventListener('click', guard, true);
  }, [dirty]);

  // Restart button for requires_restart files and the write
  // controls (config:edit / config:rollback). A failed read hides the restart
  // button and leaves the write controls enabled: the API enforces the rights
  // either way.
  const { me } = useMe();
  const permissions = me?.permissions;
  const canRestart = hasPermission(me, 'server:restart');
  const driftBlockedReason = useCallback(
    (name: string, action: 'accept' | 'revert') =>
      writeBlockedReason(permissions, name, action === 'accept' ? 'edit' : 'rollback') ??
      (action === 'revert' ? gameWrittenBlockedReason(name) : null),
    [permissions],
  );
  const [restarting, setRestarting] = useState(false);
  const [resetting, setResetting] = useState(false);

  const { files, source, unavailable, refreshFiles } = useConfigFiles(id, setErr);
  // An external server's files are a read-only copy pushed by its game host (issue #212): no
  // edit, restore, reset, restart or drift action is offered, and the API refuses them anyway.
  const readOnly = source.readOnly;
  const readOnlyRef = useRef(readOnly);
  useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);
  const history = useConfigHistory(id, selected, tab, setErr);
  const { reset: resetHistory } = history;

  /** Shows the outcome of a write: a success message, or a warning when it did not reach the game. */
  const reportWrite = useCallback((result: WriteResult, done: string) => {
    const { text, tone } = describeWriteResult(result, done);
    if (tone === 'warn') {
      setMsg(null);
      setWarning(text);
      return;
    }
    setWarning(null);
    setMsg(text);
  }, []);

  /** Puts a newer disk version into the editor as its new base; the caller made sure no edits are lost. */
  const adoptDiskVersion = useCallback((change: { sha: string; content: string }) => {
    const incoming = decodeFile(change.content);
    setContent(incoming.text);
    setServerContent(incoming.text);
    setFormat(incoming.format);
    setMixedEolAcknowledged(false);
    setServerSha(change.sha);
    setDirty(false);
    setExternalChange(null);
    setSaveRejected(false);
  }, []);

  // A newer disk version is a question only when it would replace unsaved edits; an editor
  // without edits just shows it.
  const onExternalChange = useCallback(
    (change: { sha: string; content: string }) => {
      if (dirtyRef.current) {
        setExternalChange(change);
        return;
      }
      adoptDiskVersion(change);
      setMsg(
        readOnlyRef.current
          ? 'Файл обновлён: с игрового хоста пришла новая копия'
          : 'Файл обновлён: на диске появилась новая версия',
      );
    },
    [adoptDiskVersion],
  );
  useExternalChangeWatch(id, selected, selectedRef, serverShaRef, onExternalChange);

  const load = useCallback(
    async (name: string) => {
      setErr(null);
      setMsg(null);
      setWarning(null);
      // История, blame и diff принадлежат прежнему файлу; повторная загрузка
      // того же файла (после восстановления версии) их не трогает.
      const switching = selectedRef.current !== name;
      if (switching) {
        resetHistory();
        setContent('');
        setServerContent('');
        setServerSha(null);
        setFormat(PLAIN_FORMAT);
        setDirty(false);
        setCommitMessage('');
        setFileStatus('loading');
      }
      setSelected(name);
      // The open file lives in the URL (`?file=`), so a reload or a shared link reopens it.
      // The native History API keeps useSearchParams in sync without a router navigation.
      if (new URLSearchParams(window.location.search).get('file') !== name) {
        window.history.replaceState(null, '', `?file=${encodeURIComponent(name)}`);
      }
      setTab('editor');
      setEditing(false);
      setExternalChange(null);
      setSaveRejected(false);
      setMixedEolAcknowledged(false);
      try {
        const j = await apiFetch<{ content: string; sha256: string | null }>(
          `/api/v1/servers/${id}/configs/${name}`,
        );
        // The operator may have clicked another file while this request was in flight; an
        // out-of-order response must not land under the wrong file's editor.
        if (selectedRef.current !== name) return;
        const loaded = decodeFile(j.content);
        setContent(loaded.text);
        setServerContent(loaded.text);
        setFormat(loaded.format);
        setServerSha(j.sha256);
        setDirty(false);
        setCommitMessage('');
        setMissing(false);
        setFileStatus('ready');
      } catch (e) {
        if (selectedRef.current !== name) return;
        // A file that is not on disk opens empty, and Save creates it. Only a 404 from a read
        // means that: any other failure (bridge down) must not pass for an absent file.
        if (
          e instanceof ApiError &&
          e.status === 404 &&
          e.jsonBody<{ error?: string }>()?.error === 'file_not_found'
        ) {
          setContent('');
          setServerContent('');
          setFormat(PLAIN_FORMAT);
          setServerSha(null);
          setDirty(false);
          setMissing(true);
          setFileStatus('ready');
          return;
        }
        setErr(describeConfigError(e));
        if (switching) setFileStatus('failed');
      }
    },
    [id, resetHistory],
  );

  const drift = useConfigDrift(id, selectedRef, setErr, setMsg, load);
  const { refreshDrift } = drift;

  const applyExternalChange = useCallback(() => {
    if (!externalChange) return;
    adoptDiskVersion(externalChange);
    setMsg('Загружена новая версия с диска');
  }, [externalChange, adoptDiskVersion]);

  const acceptExternalChange = useCallback(() => {
    if (!externalChange) return;
    if (dirtyRef.current) {
      setConfirmation({ kind: 'load-disk-version' });
      return;
    }
    applyExternalChange();
  }, [externalChange, applyExternalChange]);

  /**
   * Keeps the operator's text but takes the disk version as the new base, so
   * the next Save passes the base check and overwrites it. Reached only through
   * a confirmation.
   */
  const overwriteExternalChange = useCallback(() => {
    if (!externalChange) return;
    const incoming = decodeFile(externalChange.content);
    setServerContent(incoming.text);
    setFormat(incoming.format);
    setMixedEolAcknowledged(false);
    setServerSha(externalChange.sha);
    setDirty(contentRef.current !== incoming.text);
    setExternalChange(null);
    setSaveRejected(false);
    setMsg('Основа обновлена до версии с диска — следующее сохранение перезапишет её');
  }, [externalChange]);

  const dismissExternalChange = useCallback(() => {
    setExternalChange(null);
    setSaveRejected(false);
  }, []);

  /**
   * After a refused Save: fetches the version now on disk and offers it, while
   * the editor keeps the operator's text and the old base.
   */
  async function surfaceDiskVersion(target: string) {
    setSaveRejected(true);
    try {
      const j = await apiFetch<{ content: string; sha256: string | null }>(
        `/api/v1/servers/${id}/configs/${target}`,
      );
      if (selectedRef.current !== target) return;
      if (j.sha256 && j.sha256 !== serverShaRef.current) {
        setExternalChange({ sha: j.sha256, content: j.content });
        return;
      }
      setSaveRejected(false);
      setMsg('Файл на диске снова совпадает с открытой версией — повторите сохранение');
    } catch (e) {
      if (selectedRef.current !== target) return;
      setErr(describeConfigError(e));
    }
  }

  async function save() {
    if (!selected) return;
    // Captured up front: a response must not be applied to whatever file is open when it
    // resolves after the operator switched files.
    const target = selected;
    const savedContent = content;
    setSaving(true);
    setErr(null);
    setMsg(null);
    setWarning(null);
    try {
      const j = await apiFetch<WriteResult>(`/api/v1/servers/${id}/configs/${target}`, {
        method: 'PUT',
        // base_sha256 lets the API refuse the write with 409 if the file changed on disk since this
        // content was loaded, so a concurrent edit or worker write is not silently clobbered.
        json: {
          content: encodeFile(savedContent, format),
          message: commitMessage || undefined,
          base_sha256: serverShaRef.current ?? undefined,
        },
      });
      if (selectedRef.current !== target) return;
      // Text typed while the request was in flight is not part of what was
      // saved: it stays an unsaved edit instead of being marked as stored.
      const typedWhileSaving = contentRef.current !== savedContent;
      setServerContent(savedContent);
      setFormat((current) => ({ ...current, mixed: false }));
      if (j.sha256) setServerSha(j.sha256);
      setDirty(typedWhileSaving);
      setEditing(typedWhileSaving);
      setExternalChange(null);
      setSaveRejected(false);
      setCommitMessage('');
      setMissing(false);
      reportWrite(j, 'Сохранено');
      void refreshFiles();
    } catch (e) {
      if (e instanceof ApiError && e.jsonBody<{ error?: string }>()?.error === 'stale_base') {
        if (selectedRef.current === target) await surfaceDiskVersion(target);
        return;
      }
      if (selectedRef.current !== target) return;
      setErr(describeConfigError(e));
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    setContent(serverContent);
    setDirty(false);
    setEditing(false);
    setSaveRejected(false);
    setMixedEolAcknowledged(false);
    setMsg(null);
  }

  async function restore(vid: string) {
    if (!selected) return;
    const target = selected;
    setRestoring(vid);
    try {
      const result = await apiFetch<WriteResult>(
        `/api/v1/servers/${id}/configs/${target}/restore/${vid}`,
        { method: 'POST', json: {} },
      );
      // The operator may have opened another file while the request ran: the
      // restore still happened, but it must not reopen `target` over their view.
      if (selectedRef.current !== target) {
        reportWrite(result, `${target}: восстановлено как новая версия`);
        return;
      }
      await history.loadHistory();
      await load(target);
      reportWrite(result, 'Восстановлено как новая версия');
    } catch (e) {
      setErr(describeConfigError(e));
    } finally {
      setRestoring(null);
    }
  }

  async function restartServer() {
    if (restarting) return;
    setRestarting(true);
    setErr(null);
    setMsg(null);
    try {
      await apiSend(`/api/v1/servers/${id}/restart`, { method: 'POST' });
      setMsg('Сервер перезапускается…');
    } catch (e) {
      setErr(describeConfigError(e));
    } finally {
      setRestarting(false);
    }
  }

  // Reopen the file named in `?file=` once the list is known; a name that is not in the list
  // (renamed, typo) is ignored and the page waits for a click as before.
  const searchParams = useSearchParams();
  const requestedFile = searchParams.get('file');
  const openedFromUrl = useRef(false);
  useEffect(() => {
    if (openedFromUrl.current || !requestedFile || selectedRef.current !== null) return;
    if (!files.some((f) => f.name === requestedFile)) return;
    openedFromUrl.current = true;
    void load(requestedFile);
  }, [files, requestedFile, load]);

  // На телефоне и планшете редактор стоит под списком файлов: после выбора файла прокручиваем к
  // нему, иначе тап выглядит так, будто ничего не произошло (ревью П5 W19).
  const listTopRef = useRef<HTMLDivElement>(null);
  const editorTopRef = useRef<HTMLDivElement>(null);
  const scrollToEditorRef = useRef(false);
  useEffect(() => {
    if (!selected || !scrollToEditorRef.current) return;
    scrollToEditorRef.current = false;
    if (typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia(STACKED_LAYOUT).matches) return;
    const target = editorTopRef.current;
    if (!target) return;
    const scroll = () => target.scrollIntoView?.({ block: 'start' });
    scroll();
    // Редактор дорастает до полной высоты уже после первого кадра (Monaco монтируется позже),
    // и у низа страницы прокрутка не доходила до него: докручиваем при каждом росте блока
    // редактора, пока пользователь сам не тронул страницу, но не дольше 2 с (Recheck П5 W19).
    const container = target.parentElement;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(scroll);
    observer.observe(container);
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      for (const name of USER_SCROLL_EVENTS) window.removeEventListener(name, stop);
    };
    const timer = window.setTimeout(stop, 2000);
    for (const name of USER_SCROLL_EVENTS) window.addEventListener(name, stop, { passive: true });
    return stop;
  }, [selected]);

  const selectFile = useCallback(
    (name: string) => {
      scrollToEditorRef.current = true;
      if (dirty) {
        setConfirmation({ kind: 'switch-file', name });
        return;
      }
      void load(name);
    },
    [dirty, load],
  );

  const requestDriftResolution = useCallback(
    (name: string, action: 'accept' | 'revert') => setConfirmation({ kind: 'drift', name, action }),
    [],
  );

  async function resetToDefault(name: string) {
    if (resetting) return;
    setResetting(true);
    setErr(null);
    setMsg(null);
    setWarning(null);
    try {
      const result = await apiFetch<WriteResult>(
        `/api/v1/servers/${id}/configs/${name}/reset-default`,
        { method: 'POST', json: {} },
      );
      await refreshDrift();
      if (selectedRef.current === name) await load(name);
      reportWrite(result, `${name}: сброшен к депо-дефолту`);
    } catch (e) {
      setErr(describeConfigError(e));
    } finally {
      setResetting(false);
    }
  }

  async function runConfirmation() {
    const pending = confirmation;
    if (!pending) return;
    switch (pending.kind) {
      case 'switch-file':
        setConfirmation(null);
        await load(pending.name);
        return;
      case 'leave-page':
        setConfirmation(null);
        setDirty(false);
        router.push(pending.href);
        return;
      case 'restore':
        await restore(pending.versionId);
        break;
      case 'restart':
        await restartServer();
        break;
      case 'drift':
        await drift.resolveDrift(pending.name, pending.action);
        break;
      case 'reset':
        await resetToDefault(pending.name);
        break;
      case 'load-disk-version':
        applyExternalChange();
        break;
      case 'overwrite-disk-version':
        overwriteExternalChange();
        break;
    }
    setConfirmation(null);
  }

  function confirmationBusy(pending: Confirmation): boolean {
    switch (pending.kind) {
      case 'switch-file':
      case 'leave-page':
      case 'load-disk-version':
      case 'overwrite-disk-version':
        return false;
      case 'restore':
        return restoring !== null;
      case 'restart':
        return restarting;
      case 'drift':
        return drift.driftBusy !== null;
      case 'reset':
        return resetting;
    }
  }

  const selectedFile = files.find((f) => f.name === selected) ?? null;
  const isManagedAdmins = selected === 'Admins.cfg' && managedSegmentLineRange(content) !== null;
  const showRestart = !readOnly && selectedFile?.behavior === 'requires_restart' && canRestart;
  // After a write whose live reload failed, a restart is the way to apply it, whatever the file.
  const offerRestartAfterWarning = canRestart && warning !== null;
  const showReset =
    !readOnly &&
    selected !== null &&
    !RESET_EXCLUDED_FILES.includes(selected) &&
    gameWrittenBlockedReason(selected) === null;
  const { handleEditorMount, segmentNotice } = useManagedSegmentGuard(content, isManagedAdmins);
  const editBlockedReason = selected ? writeBlockedReason(permissions, selected, 'edit') : null;
  const rollbackBlockedReason = selected
    ? (writeBlockedReason(permissions, selected, 'rollback') ?? gameWrittenBlockedReason(selected))
    : null;

  const dialog = confirmation ? confirmationText(confirmation) : null;
  const confirmationDiscardsEdits =
    dirty &&
    confirmation !== null &&
    (confirmation.kind === 'restore' ||
      (confirmation.kind === 'reset' && confirmation.name === selected) ||
      (confirmation.kind === 'drift' && confirmation.name === selected));

  if (unavailable) {
    return (
      <PageContainer>
        <h2 className="text-[17px] font-semibold text-ink">Конфигурация сервера</h2>
        <Card as="section">
          <ConfigsUnavailableNotice reason={unavailable} />
        </Card>
      </PageContainer>
    );
  }

  if (source.readOnly && source.snapshotAt === null) {
    return (
      <PageContainer>
        <h2 className="text-[17px] font-semibold text-ink">Конфигурация сервера</h2>
        {err ? (
          <InlineBanner tone="crit" title="Запрос к серверу не прошёл" description={err} />
        ) : null}
        <NoSnapshotNotice serverId={id} />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Заголовок страницы — имя сервера в layout раздела; здесь h2. */}
        <h2 className="text-[17px] font-semibold text-ink">Конфигурация сервера</h2>
      </div>

      {err ? (
        <InlineBanner
          tone="crit"
          title="Запрос к серверу не прошёл"
          description={err}
          action={
            <Button
              size="sm"
              onClick={() => {
                setErr(null);
                void refreshFiles();
                // Открытый файл перечитывается только когда в нём нет правок:
                // «Повторить» не имеет права молча стереть несохранённое.
                if (selected && !dirtyRef.current) void load(selected);
              }}
            >
              Повторить
            </Button>
          }
        />
      ) : null}
      {msg ? (
        <InlineBanner
          tone="good"
          title={msg}
          onDismiss={() => setMsg(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}
      {warning ? (
        <div data-testid="write-warning">
          <InlineBanner
            tone="warn"
            title={warning}
            action={
              offerRestartAfterWarning ? (
                <Button
                  size="sm"
                  loading={restarting}
                  onClick={() => setConfirmation({ kind: 'restart' })}
                >
                  Рестарт сервера
                </Button>
              ) : undefined
            }
            onDismiss={() => setWarning(null)}
            dismissLabel="Скрыть предупреждение"
          />
        </div>
      ) : null}

      {externalChange ? (
        <div data-testid="external-change-banner">
          <InlineBanner
            tone="warn"
            title={
              saveRejected
                ? 'Сохранение отклонено — файл изменён на диске'
                : 'Файл изменён извне — открыть новую версию?'
            }
            description={
              dirty
                ? 'Ваши правки остались в редакторе и ничего не перезаписали. Загрузите версию с диска (правки пропадут) или перезапишите её своими правками осознанно.'
                : 'На диске появилось содержимое новее того, что открыто в редакторе.'
            }
            action={
              <div className="flex items-center gap-2">
                <Button size="sm" variant="primary" onClick={acceptExternalChange}>
                  Загрузить версию с диска
                </Button>
                {dirty ? (
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => setConfirmation({ kind: 'overwrite-disk-version' })}
                  >
                    Перезаписать своими правками
                  </Button>
                ) : null}
                <Button size="sm" onClick={dismissExternalChange}>
                  Скрыть
                </Button>
              </div>
            }
          />
        </div>
      ) : null}

      {source.readOnly && source.snapshotAt ? (
        <SnapshotBanner serverId={id} snapshotAt={source.snapshotAt} />
      ) : null}

      {readOnly ? null : (
        <DriftPanel
          items={drift.driftItems}
          diff={drift.driftDiff}
          busy={drift.driftBusy !== null}
          onOpenDiff={drift.openDriftDiff}
          onCloseDiff={drift.closeDriftDiff}
          onResolve={requestDriftResolution}
          blockedReason={driftBlockedReason}
        />
      )}

      <div ref={listTopRef} className="scroll-mt-16" />
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <FileList
          files={files}
          selected={selected}
          driftItems={readOnly ? NO_DRIFT : drift.driftItems}
          onSelect={selectFile}
          readOnly={readOnly}
        />

        {/* Пока файл не выбран, на телефоне пустой карточки нет, а на desktop она не тянется
            на высоту списка (§2.B). */}
        <Card
          padding="none"
          as="section"
          className={selected ? undefined : 'hidden lg:block lg:self-start'}
        >
          {!selected ? (
            <EmptyState
              title="Файл не выбран"
              description="Выберите файл в списке слева — он откроется в редакторе, вместе с историей версий и авторством строк."
            />
          ) : (
            <>
              <div ref={editorTopRef} className="scroll-mt-16 lg:hidden">
                <button
                  type="button"
                  onClick={() => listTopRef.current?.scrollIntoView?.({ block: 'start' })}
                  className="flex min-h-10 w-full items-center gap-1 border-b border-line px-4 text-left text-xs text-accent"
                >
                  <span aria-hidden="true">←</span> К списку файлов
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13px] font-semibold text-ink">{selected}</span>
                  {selectedFile ? (
                    <Badge
                      tone={BEHAVIOR_BADGE[selectedFile.behavior].tone}
                      size="sm"
                      title={BEHAVIOR_BADGE[selectedFile.behavior].hint}
                    >
                      {BEHAVIOR_BADGE[selectedFile.behavior].label}
                    </Badge>
                  ) : null}
                  {dirty ? (
                    <Badge tone="warn" size="sm">
                      изменено
                    </Badge>
                  ) : null}
                  {showRestart ? (
                    <Button
                      size="sm"
                      loading={restarting}
                      onClick={() => setConfirmation({ kind: 'restart' })}
                    >
                      Рестарт сервера
                    </Button>
                  ) : null}
                  {showReset ? (
                    <Button
                      size="sm"
                      loading={resetting}
                      disabled={editBlockedReason !== null}
                      title={editBlockedReason ?? undefined}
                      onClick={() => setConfirmation({ kind: 'reset', name: selected })}
                    >
                      Сброс к дефолту
                    </Button>
                  ) : null}
                </div>
                <SegmentedControl
                  items={TABS}
                  value={tab}
                  onChange={(value) => setTab(value as Tab)}
                  size="sm"
                  ariaLabel="Что показывать по файлу"
                />
              </div>

              {tab === 'editor' && fileStatus === 'loading' ? (
                <output className="block p-4 text-sm text-ink-2">Загружаем файл…</output>
              ) : null}

              {tab === 'editor' && fileStatus === 'failed' ? (
                <EmptyState
                  title="Не удалось открыть файл"
                  description="Причина указана в сообщении об ошибке выше. «Повторить» прочитает файл ещё раз."
                />
              ) : null}

              {tab === 'editor' && fileStatus === 'ready' ? (
                <>
                  {readOnly ? null : (
                    <ManagedFileBanners
                      serverId={id}
                      selected={selected}
                      isManagedAdmins={isManagedAdmins}
                      segmentNotice={segmentNotice}
                    />
                  )}
                  {missing ? (
                    <div data-testid="missing-file-notice" className="border-b border-line p-3">
                      {readOnly ? (
                        <InlineBanner
                          tone="info"
                          title="Файла нет в последней копии с игрового хоста"
                          description="Хост не прислал этот файл: его нет в каталоге ServerConfig или он не читается. Прошлые копии остались на вкладке «История»."
                        />
                      ) : (
                        <InlineBanner
                          tone="info"
                          title="Файла нет на диске"
                          description="Редактор открыт пустым: сохранение создаст файл с этим содержимым."
                        />
                      )}
                    </div>
                  ) : null}
                  <EditorView
                    content={content}
                    savedContent={serverContent}
                    eol={format.eol}
                    mixedEol={format.mixed}
                    mixedEolAcknowledged={mixedEolAcknowledged}
                    onAcknowledgeMixedEol={() => setMixedEolAcknowledged(true)}
                    onChange={(v) => {
                      setContent(v);
                      setDirty(v !== serverContentRef.current);
                    }}
                    commitMessage={commitMessage}
                    setCommitMessage={setCommitMessage}
                    dirty={dirty}
                    saving={saving}
                    onSave={save}
                    onDiscard={discard}
                    editing={editing}
                    onStartEditing={() => setEditing(true)}
                    locked={readOnly || selected === PANEL_MANAGED_FILE}
                    editBlockedReason={editBlockedReason}
                    onMount={handleEditorMount}
                  />
                </>
              ) : null}

              {tab === 'history' && !readOnly && rollbackBlockedReason ? (
                <p className="border-b border-line px-4 py-2 text-xs text-ink-2">
                  Восстановление версий недоступно. {rollbackBlockedReason}
                </p>
              ) : null}

              {tab === 'history' ? (
                <HistoryView
                  versions={history.versions}
                  currentSha={serverSha}
                  loading={history.versionsLoading}
                  diffFrom={history.diffFrom}
                  diffFromContent={history.diffFromContent}
                  currentContent={serverContent}
                  onOpenDiff={history.openDiff}
                  onCloseDiff={history.closeDiff}
                  onRestore={(vid) =>
                    setConfirmation({ kind: 'restore', versionId: vid, name: selected })
                  }
                  restoring={restoring}
                  canRestore={
                    !readOnly && selected !== PANEL_MANAGED_FILE && rollbackBlockedReason === null
                  }
                />
              ) : null}

              {tab === 'blame' ? <BlameView blame={history.blame} /> : null}
            </>
          )}
        </Card>
      </div>

      {confirmation && dialog ? (
        <AlertDialog
          open
          onClose={() => setConfirmation(null)}
          title={dialog.title}
          body={confirmationDiscardsEdits ? `${dialog.body}${UNSAVED_EDITS_WARNING}` : dialog.body}
          confirmLabel={dialog.confirmLabel}
          tone={dialog.tone}
          busy={confirmationBusy(confirmation)}
          onConfirm={runConfirmation}
        />
      ) : null}
    </PageContainer>
  );
}
