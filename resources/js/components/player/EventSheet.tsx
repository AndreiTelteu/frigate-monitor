import { Link } from 'inertia-adapter-solid';
import { Show, createEffect, createResource, createSignal, createUniqueId, on } from 'solid-js';

import {
    eventSeek,
    forgetReview,
    markerById,
    reviewFor,
    type ReviewResponse,
} from '../../pages/Events/detail';
import { formatFriendlyMoment, t } from '../../i18n';
import { labelName } from '../../lib/labels';
import ErrorState from '../ui/ErrorState';
import LabelIcon from '../ui/LabelIcon';
import Skeleton from '../ui/Skeleton';

import HlsPlayer from './HlsPlayer';
import Icon from './icons';
import Scrubber from './Scrubber';

/**
 * One event's recording in a sheet: a bottom sheet on a phone, a centred modal from `md` up.
 *
 * It is the player and nothing else, so the timeline stays where the reader left it. A native
 * <dialog> supplies the focus trap, Escape and focus restoration; the page behind keeps its scroll
 * position because nothing navigates.
 */
export default function EventSheet(props: { eventId: string | null; onClose: () => void }) {
    let dialog!: HTMLDialogElement;
    const titleId = createUniqueId();
    const [video, setVideo] = createSignal<HTMLVideoElement | undefined>();
    const [muted, setMuted] = createSignal(true);
    const [rate, setRate] = createSignal(1);

    const [review, { refetch }] = createResource(
        () => props.eventId,
        (id, info): Promise<ReviewResponse> => {
            if (info.refetching) {
                forgetReview(id);
            }

            return reviewFor(id);
        },
    );

    createEffect(() => {
        if (!dialog) {
            return;
        }

        if (props.eventId && !dialog.open) {
            dialog.showModal?.();
        } else if (!props.eventId && dialog.open) {
            dialog.close();
        }
    });

    // A new event starts without the previous element: the scrubber must not drive a dead video.
    createEffect(on(() => props.eventId, () => setVideo(undefined)));

    const marker = () => {
        const data = review.loading ? undefined : review();

        return data && props.eventId ? markerById(data.markers, props.eventId) : null;
    };

    return (
        <dialog
            ref={dialog}
            aria-labelledby={titleId}
            onCancel={(event) => {
                event.preventDefault();
                props.onClose();
            }}
            onClose={() => {
                if (props.eventId) {
                    props.onClose();
                }
            }}
            onClick={(event) => {
                if (event.target === event.currentTarget) {
                    props.onClose();
                }
            }}
            class="m-0 mt-auto max-h-[92dvh] w-full max-w-none overflow-y-auto rounded-t-[1.25rem] rounded-b-none border border-line-strong bg-surface p-0 text-fg shadow-popover backdrop:bg-black/70 md:m-auto md:w-[min(52rem,calc(100vw-4rem))] md:rounded-panel"
        >
            <Show when={props.eventId}>
                <div class="relative">
                    {/* The grabber is only a visual cue that this is a sheet; closing is the X. */}
                    <div class="mx-auto mt-2 h-1 w-10 rounded-full bg-line-strong md:hidden" aria-hidden="true" />

                    <button
                        type="button"
                        aria-label={t('common.closeDialog')}
                        class="absolute top-2 right-2 z-10 grid size-11 place-items-center rounded-full bg-surface-raised text-fg transition-colors hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        onClick={() => props.onClose()}
                    >
                        <Icon name="close" />
                    </button>

                    <div class="flex items-center gap-3 px-4 pt-3 pr-16 pb-3">
                        <Show when={marker()}>
                            {(current) => (
                                <>
                                    <span class="grid size-10 shrink-0 place-items-center rounded-full bg-surface-raised">
                                        <LabelIcon label={current().label} class="size-6" />
                                    </span>
                                    <div class="min-w-0">
                                        <h2 id={titleId} class="truncate text-lg font-semibold text-fg">
                                            {labelName(current().label)}
                                        </h2>
                                        <p class="truncate text-sm text-fg-muted">
                                            {formatFriendlyMoment(current().start_time)}
                                            <Show when={review()}>{(data) => <> · {data().camera}</>}</Show>
                                        </p>
                                    </div>
                                </>
                            )}
                        </Show>
                        <Show when={!marker()}>
                            <h2 id={titleId} class="sr-only">
                                {t('show.player.recording')}
                            </h2>
                        </Show>
                    </div>

                    <div class="px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                        <Show
                            when={!review.error}
                            fallback={
                                <ErrorState
                                    title={t('show.playerMissing.title')}
                                    message={review.error instanceof Error ? review.error.message : String(review.error)}
                                    onRetry={() => void refetch()}
                                    retryLabel={t('common.retry')}
                                />
                            }
                        >
                            {/* `review()` keeps the previous event's value while the next one loads;
                                playing that would show the wrong recording under the new title. */}
                            <Show
                                when={!review.loading && review()}
                                fallback={<Skeleton class="aspect-video w-full rounded-panel" />}
                            >
                                {(data) => {
                                    const clips = () => data().timelines.auto ?? [];

                                    return (
                                        <Show
                                            when={clips().length > 0}
                                            fallback={
                                                <p class="rounded-panel border border-line bg-surface-raised p-4 text-sm text-fg-muted">
                                                    {t('show.noRecording.description')}
                                                </p>
                                            }
                                        >
                                            <HlsPlayer
                                                src={data().hlsUrl}
                                                startAt={eventSeek(
                                                    marker()?.start_time ?? data().range.start,
                                                    clips(),
                                                )}
                                                poster={data().snapshotUrl || undefined}
                                                rate={rate()}
                                                onRateChange={setRate}
                                                muted={muted()}
                                                onMutedChange={setMuted}
                                                onReady={(element) => {
                                                    setVideo(element);
                                                    void Promise.resolve(element.play()).catch(() => undefined);
                                                }}
                                            >
                                                <Scrubber
                                                    video={video()}
                                                    clips={clips()}
                                                    camera={data().camera}
                                                    markers={data().markers}
                                                />
                                            </HlsPlayer>
                                        </Show>
                                    );
                                }}
                            </Show>
                        </Show>

                        <Link
                            href={`/events/${encodeURIComponent(props.eventId ?? '')}`}
                            class="mt-3 flex min-h-12 items-center justify-center gap-2 rounded-panel border border-line-strong bg-surface-raised px-4 text-base font-medium text-fg transition-colors hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                            {t('timeline.openFull')}
                            <Icon name="chevronRight" class="size-5" />
                        </Link>
                    </div>
                </div>
            </Show>
        </dialog>
    );
}
