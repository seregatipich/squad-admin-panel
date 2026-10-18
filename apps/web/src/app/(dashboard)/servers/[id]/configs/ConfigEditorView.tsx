'use client';
import type { OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor/editor/editor.api';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, InlineBanner, TextInput } from '@/components/ui';
import { type Eol, mixedEolNotice } from './config-model';
import { MonacoDiff, MonacoEditor } from './monaco';

// `monaco-editor`'s package entry has broken declarations (everything resolves to an
// error type), so the types come from its `editor.api` module.
type EditorInstance = Monaco.editor.IStandaloneCodeEditor;
type MonacoInstance = typeof Monaco;

/**
 * Просмотр и правка одного файла конфигурации.
 *
 * Файл открывается только для чтения; правка включается кнопкой «Изменить». Панель
 * сохранения видна лишь в режиме правки. «Показать изменения» заменяет редактор сравнением
 * сохранённого текста с правками, чтобы перед записью в живой сервер было видно, что именно
 * уйдёт на диск; «К правке» возвращает редактор.
 *
 * @param savedContent Текст файла, каким он сохранён (левая сторона сравнения).
 * @param editing Правка разрешена оператором для текущего файла.
 * @param onStartEditing Снять режим только для чтения.
 * @param saving Идёт сохранение: редактор заперт, чтобы набранное за время запроса
 *   не потерялось, когда страница примет сохранённый текст за актуальный.
 * @param editBlockedReason Почему оператору нельзя править файл (нет права):
 *   «Изменить» остаётся, но заблокирована, а причина показана рядом.
 * @param locked Файл неизменяем в принципе (managed-сегмент): кнопки
 *   «Изменить» нет вообще, потому что нажимать её было бы не на что.
 * @param content Текст для редактора: без BOM, с единым переводом строки `eol`
 *   (см. `decodeFile` в config-model).
 * @param eol Перевод строки файла; модель Monaco приводится к нему, иначе
 *   редактор вставлял бы свой (на Windows CRLF) и сохранение меняло бы файл.
 * @param mixedEol Файл смешивал переводы строк: сохранение приведёт их к `eol`,
 *   поэтому «Сохранить» заперта, пока оператор не подтвердит это.
 * @param mixedEolAcknowledged Оператор подтвердил приведение переводов строк.
 * @param onAcknowledgeMixedEol Подтвердить приведение переводов строк к `eol`.
 */
export function EditorView(props: {
  content: string;
  savedContent: string;
  eol: Eol;
  mixedEol: boolean;
  mixedEolAcknowledged: boolean;
  onAcknowledgeMixedEol: () => void;
  onChange: (v: string) => void;
  commitMessage: string;
  setCommitMessage: (v: string) => void;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  editing: boolean;
  onStartEditing: () => void;
  locked?: boolean;
  editBlockedReason?: string | null;
  onMount?: OnMount;
}) {
  const readOnly = props.locked || !props.editing || props.saving;
  const editorRef = useRef<EditorInstance | null>(null);
  const monacoRef = useRef<MonacoInstance | null>(null);
  const { eol, onMount } = props;

  const applyEol = useCallback(() => {
    const model = editorRef.current?.getModel();
    const monaco = monacoRef.current;
    if (!model || !monaco) return;
    model.setEOL(
      eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF,
    );
  }, [eol]);

  const handleMount = useCallback<OnMount>(
    (editor: EditorInstance, monaco: MonacoInstance) => {
      editorRef.current = editor;
      monacoRef.current = monaco;
      applyEol();
      onMount?.(editor, monaco);
    },
    [applyEol, onMount],
  );

  useEffect(() => {
    applyEol();
  }, [applyEol]);

  const notice = props.mixedEol ? mixedEolNotice(props.eol) : null;
  const [reviewRequested, setReviewRequested] = useState(false);
  // Without edits there is nothing to compare; the review closes by itself after a save or
  // «Отмена», and the next edit starts in the editor again.
  const reviewing = reviewRequested && props.dirty && props.editing;
  useEffect(() => {
    if (!props.dirty) setReviewRequested(false);
  }, [props.dirty]);

  return (
    <>
      {notice && !props.locked ? (
        <InlineBanner
          tone="warn"
          title={notice.title}
          description={notice.description}
          action={
            props.mixedEolAcknowledged ? null : (
              <Button size="sm" onClick={props.onAcknowledgeMixedEol}>
                Привести к {props.eol}
              </Button>
            )
          }
        />
      ) : null}
      {props.editing && !props.locked ? (
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <TextInput
            value={props.commitMessage}
            onChange={(e) => props.setCommitMessage(e.target.value)}
            placeholder="Комментарий к изменению (необязательно)"
            aria-label="Комментарий к изменению"
            maxLength={500}
            className="flex-1"
          />
          <Button
            variant="ghost"
            onClick={() => setReviewRequested(!reviewing)}
            disabled={!props.dirty || props.saving}
          >
            {reviewing ? 'К правке' : 'Показать изменения'}
          </Button>
          <Button onClick={props.onDiscard} disabled={props.saving}>
            Отмена
          </Button>
          <Button
            variant="primary"
            onClick={props.onSave}
            loading={props.saving}
            disabled={!props.dirty || (props.mixedEol && !props.mixedEolAcknowledged)}
          >
            Сохранить
          </Button>
        </div>
      ) : null}
      {reviewing ? (
        <div data-testid="pending-changes-diff">
          <MonacoDiff
            height="65vh"
            language="ini"
            theme="vs-dark"
            original={props.savedContent}
            modified={props.content}
            options={{
              readOnly: true,
              minimap: { enabled: false },
              fontSize: 13,
              renderSideBySide: true,
              scrollBeyondLastLine: false,
            }}
          />
        </div>
      ) : null}
      <div className={reviewing ? 'hidden' : 'relative'}>
        <MonacoEditor
          height="65vh"
          defaultLanguage="ini"
          theme="vs-dark"
          value={props.content}
          onChange={(v) => props.onChange(v ?? '')}
          onMount={handleMount}
          options={{
            minimap: { enabled: false },
            fontSize: 13,
            wordWrap: 'on',
            renderWhitespace: 'boundary',
            scrollBeyondLastLine: false,
            readOnly,
          }}
        />
        {!props.editing && !props.locked ? (
          <div className="absolute right-4 bottom-4 z-10 flex items-center gap-2">
            {props.editBlockedReason ? (
              <span className="rounded bg-surface px-2 py-1 text-xs text-ink-2">
                {props.editBlockedReason}
              </span>
            ) : null}
            <Button
              variant="success"
              size="sm"
              onClick={props.onStartEditing}
              disabled={Boolean(props.editBlockedReason)}
            >
              Изменить
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}
