'use client';

import { useCallback, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  DateTime,
  EmptyState,
  InlineBanner,
  SafeExternalLink,
  Skeleton,
  TextInput,
} from '@/components/ui';
import { apiFetch, describeHttpError } from '@/lib/api';
import type { LiveEvent } from '@/lib/live-bus';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useSectionResource } from '@/lib/use-section-resource';
import { MediaPublishControl } from './MediaPublishControl';
import type { MediaPublication } from './media-publications';

interface EvidenceLink {
  id: string;
  entity_type: string;
  entity_id: string;
  created_at: string;
}

interface EvidenceMedia {
  id: string;
  kind: 'video' | 'image' | 'external_link';
  original_filename: string;
  external_url: string | null;
  title: string | null;
  /** Non-null when the file arrived through a one-time link. */
  upload_token_id: string | null;
}

interface EvidenceItem {
  link: EvidenceLink;
  media: EvidenceMedia;
  /** The file's publications, embedded so the card needs no per-file request. */
  publications: MediaPublication[];
}

interface EvidenceListResponse {
  items: Array<Omit<EvidenceItem, 'publications'> & { publications?: MediaPublication[] }>;
  /** The viewer's `can_manage_media` flag, which gates «Опубликовать». */
  can_manage_media?: boolean;
}

/** One shared empty list, so a file without publications keeps a stable prop. */
const NO_PUBLICATIONS: MediaPublication[] = [];

interface MintedUploadLink {
  upload_url: string;
  expires_at: string;
}

function evidenceLabel(media: EvidenceMedia): string {
  return media.title ?? media.original_filename;
}

/**
 * "Доказательства" player-card section: media evidence attached to this player directly
 * (`entity_type='player'`) or via a moderation action against them, from
 * `GET /api/v1/players/:id/media`. Stored files play inline through the Range-streaming route
 * (`/api/v1/media/:id/stream`); external links open in a new tab. Hidden for viewers without
 * panel access.
 *
 * "Получить ссылку для загрузки" mints a one-time, pre-bound link whose raw token the API returns
 * exactly once, so it is rendered once and never refetched. Files that arrived through such a
 * link are labelled anonymous, and the `media.uploaded` live event (delivered only to the admin
 * who minted the link) refreshes the list in place.
 *
 * Publications and `can_manage_media` come with the listing and go to {@link MediaPublishControl}.
 * `refreshKey` lets the page reload the list after a change made elsewhere on the card.
 */
export function EvidenceSection({
  playerId,
  refreshKey = 0,
}: {
  playerId: string;
  /** Bump to reload the list; `0` (the default) never triggers a reload. */
  refreshKey?: number;
}) {
  const { data, loading, hidden, error, refresh } = useSectionResource<EvidenceListResponse>(
    `/api/v1/players/${encodeURIComponent(playerId)}/media`,
    { reloadToken: refreshKey },
  );
  const items: EvidenceItem[] | undefined = data?.items.map((item) => ({
    ...item,
    publications: item.publications ?? NO_PUBLICATIONS,
  }));
  const canManageMedia = data?.can_manage_media ?? false;
  const [minting, setMinting] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [mintedLink, setMintedLink] = useState<MintedUploadLink | null>(null);

  const onUploaded = useCallback(
    (event: Extract<LiveEvent, { type: 'media.uploaded' }>) => {
      // A link bound to a different player's card can't affect this list; a
      // moderation-action or untargeted upload might, so refetch for those.
      if (event.data.target_entity_type === 'player' && event.data.target_entity_id !== playerId) {
        return;
      }
      void refresh();
    },
    [refresh, playerId],
  );
  useLiveSubscription('media.uploaded', onUploaded);

  const mintUploadLink = useCallback(async () => {
    setMinting(true);
    setMintError(null);
    try {
      const body = await apiFetch<MintedUploadLink>('/api/v1/media/upload-tokens', {
        method: 'POST',
        json: { target_entity_type: 'player', target_entity_id: playerId },
      });
      setMintedLink(body);
    } catch {
      setMintError('Не удалось создать ссылку.');
    } finally {
      setMinting(false);
    }
  }, [playerId]);

  if (hidden) return null;

  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Доказательства"
        count={items && items.length > 0 ? items.length : undefined}
        actions={
          <Button size="sm" loading={minting} onClick={() => void mintUploadLink()}>
            Получить ссылку для загрузки
          </Button>
        }
      />

      <CardBody className="space-y-3">
        {mintError ? <InlineBanner tone="crit" title={mintError} /> : null}

        {mintedLink ? (
          <InlineBanner
            tone="info"
            title="Одноразовая ссылка для загрузки"
            description={
              <div className="space-y-1">
                <TextInput
                  data-testid="upload-link-value"
                  readOnly
                  value={mintedLink.upload_url}
                  aria-label="Одноразовая ссылка для загрузки"
                  className="font-mono"
                />
                <p>
                  Ссылка показывается один раз, работает один раз и истекает{' '}
                  <DateTime value={mintedLink.expires_at} />.
                </p>
              </div>
            }
          />
        ) : null}

        {error ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить доказательства"
            description={describeHttpError(error)}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        ) : loading ? (
          <Skeleton variant="block" count={2} label="Загрузка доказательств" />
        ) : !items || items.length === 0 ? (
          <EmptyState
            title="Доказательств нет."
            description="К этому игроку не приложено ни одной записи, скриншота или ссылки."
          />
        ) : (
          <ul className="space-y-3">
            {items.map(({ link, media, publications }) => (
              <li key={link.id} className="rounded-ctl border border-line p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] text-ink">{evidenceLabel(media)}</span>
                  <DateTime value={link.created_at} className="text-xs text-ink-3" />
                </div>
                {media.upload_token_id ? (
                  <span className="mt-1 inline-block">
                    <Badge tone="warn" size="sm">
                      загружено по ссылке, аноним
                    </Badge>
                  </span>
                ) : null}
                {media.kind === 'external_link' ? (
                  media.external_url && (
                    <SafeExternalLink
                      href={media.external_url}
                      className="mt-2 block text-accent no-underline hover:brightness-110"
                    />
                  )
                ) : media.kind === 'image' ? (
                  // biome-ignore lint/performance/noImgElement: authenticated /api/v1/media stream, not optimizable by next/image
                  <img
                    src={`/api/v1/media/${media.id}/stream`}
                    alt={evidenceLabel(media)}
                    className="mt-2 max-h-64 w-full rounded-ctl object-contain"
                  />
                ) : (
                  // biome-ignore lint/a11y/useMediaCaption: evidence clips have no authored captions
                  <video
                    controls
                    src={`/api/v1/media/${media.id}/stream`}
                    className="mt-2 max-h-64 w-full rounded-ctl"
                  />
                )}
                <MediaPublishControl
                  mediaId={media.id}
                  mediaKind={media.kind}
                  initialPublications={publications}
                  canManage={canManageMedia}
                />
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
