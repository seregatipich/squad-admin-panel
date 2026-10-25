'use client';

import { useId, useState } from 'react';
import { useApiResource } from '@/lib/use-polled-resource';
import { buildChatQuery, EMPTY_CHAT_FILTERS, parseChatPage, scopeLabel } from './chat-history';
import s from './profile.module.css';
import { fmtShortDateTime, highlightSegments, splitChatCommand } from './profile-format';
import { ChevronIcon } from './profile-icons';

const CHANNELS = [
  { value: '', label: 'Все каналы' },
  { value: 'team', label: 'Команда' },
  { value: 'squad', label: 'Отряд' },
  { value: 'admin', label: 'Админ' },
] as const;

const LIMITS = [10, 25, 50] as const;

function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightSegments(text, query).map((segment, index) =>
        segment.match ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and rebuilt on every query
          <mark key={index}>{segment.text}</mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and rebuilt on every query
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/**
 * «Чат»: the player's latest messages (channel and count filters go to the API); the search
 * box filters the loaded rows in place, hiding the rest and marking the matches. A leading
 * `!command` renders as a mono chip while no search is typed.
 */
export function ChatCard({ playerId }: { playerId: string }) {
  const [scope, setScope] = useState('');
  const [limit, setLimit] = useState<number>(LIMITS[0]);
  const [query, setQuery] = useState('');
  const searchId = useId();
  const channelId = useId();
  const limitId = useId();
  const read = useApiResource(
    `/api/v1/chat/messages${buildChatQuery(playerId, { ...EMPTY_CHAT_FILTERS, scope }, null, limit)}`,
    { parse: parseChatPage },
  );
  const needle = query.trim().toLowerCase();
  const messages = (read.data?.items ?? []).filter(
    (message) => !needle || message.message.toLowerCase().includes(needle),
  );

  return (
    <section aria-label="Чат игрока" className={s.card}>
      <div className={s.chd}>
        <h2 className={s.ttl}>Чат</h2>
        <div className={s.filters}>
          <label htmlFor={searchId} className={s.sr}>
            Поиск по сообщениям
          </label>
          <input
            id={searchId}
            className={`${s.in} ${s.wSearch}`}
            type="search"
            placeholder="Поиск по тексту…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <label htmlFor={channelId} className={s.sr}>
            Канал
          </label>
          <span className={`${s.sel} ${s.wChannel}`}>
            <select
              id={channelId}
              className={s.in}
              value={scope}
              onChange={(event) => setScope(event.target.value)}
            >
              {CHANNELS.map((channel) => (
                <option key={channel.value} value={channel.value}>
                  {channel.label}
                </option>
              ))}
            </select>
            <ChevronIcon />
          </span>
          <label htmlFor={limitId} className={s.sr}>
            Количество сообщений
          </label>
          <span className={`${s.sel} ${s.wLimit}`}>
            <select
              id={limitId}
              className={s.in}
              value={limit}
              onChange={(event) => setLimit(Number(event.target.value))}
            >
              {LIMITS.map((value) => (
                <option key={value} value={value}>
                  {value} сообщений
                </option>
              ))}
            </select>
            <ChevronIcon />
          </span>
        </div>
      </div>
      {needle ? (
        <output className={s.sr} aria-live="polite">
          Найдено сообщений: {messages.length}
        </output>
      ) : null}
      {read.errorMessage ? (
        <div className={s.errText}>{read.errorMessage}</div>
      ) : !read.data ? (
        <div className={s.empty}>Загрузка…</div>
      ) : (
        <table className={s.chat} aria-label="История чата игрока">
          <thead>
            <tr className={`${s.row} ${s.rChat} ${s.rh}`}>
              <th scope="col">Время</th>
              <th scope="col">Канал</th>
              <th scope="col">Сообщение</th>
            </tr>
          </thead>
          <tbody>
            {messages.length === 0 ? (
              <tr className={`${s.row} ${s.rChat}`}>
                <td className={s.nil} colSpan={3} style={{ gridColumn: '1 / -1' }}>
                  Сообщений нет
                </td>
              </tr>
            ) : (
              messages.map((message) => {
                const { command, rest } = splitChatCommand(message.message);
                return (
                  <tr key={message.id} className={`${s.row} ${s.rChat}`}>
                    <td className={s.mono}>{fmtShortDateTime(message.sentAt)}</td>
                    <td>
                      <span className={`${s.tag} ${s.tgOff}`}>{scopeLabel(message.scope)}</span>
                    </td>
                    <td className={s.mono}>
                      {needle || !command ? (
                        <Highlighted text={message.message} query={query} />
                      ) : (
                        <>
                          <span className={s.cmd}>{command}</span>
                          {rest}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}
