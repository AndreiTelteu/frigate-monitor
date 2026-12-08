import { Link, router, usePage } from 'inertia-adapter-solid';
import {
    For,
    Show as When,
    createEffect,
    createMemo,
    createResource,
    createSignal,
    onCleanup,
    onMount,
} from 'solid-js';

import HlsPlayer from '../../components/player/HlsPlayer';
import Icon from '../../components/player/icons';
import { cx } from '../../lib/classes';
import Scrubber from '../../components/player/Scrubber';
import {
    allowsRepeat,
    seekMedia,
    shortcutFor,
    stepFrame,
    type Shortcut,
} from '../../components/player/keyboard';
import {
    MODE_INFO,
    PLAYBACK_MODES,
    clampPlaybackRate,
    eventAtTime,
    mediaEndAction,
    modeActionAt,
    nextRecordedEvent,
    readStoredMode,
    readStoredRate,
    storeMode,
    storeRate,
    type ModeAction,
    type PlaybackMode,
} from '../../components/player/modes';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import ErrorState from '../../components/ui/ErrorState';
import Input from '../../components/ui/Input';
import Select from '../../components/ui/Select';
import AppLayout from '../../layouts/AppLayout';
import {
    addTag,
    availableToAttach,
    draftNote,
    insertNote,
    removeNote,
    removeTag,
    resolveNote,
    type NoteItem,
    type TagItem,
} from '../../lib/notes';
import { clipFileName, shareUrl, sharedPosition } from '../../lib/share';
import { labelName } from '../../lib/labels';
import { wallTime } from '../../lib/vod';
import { apiErrorMessage } from '../../lib/api-errors';
import {
    formatDuration as formatIntlDuration,
    formatFriendlyMoment,
    formatMoment as formatIntlMoment,
    t,
} from '../../i18n';

import EventMeta from './EventMeta';
import {
    eventIdFromUrl,
    eventSeek,
    eventUrl,
    fetchRangeManifest,
    forgetReview,
    markerById,
    planNavigation,
    playingEventAt,
    replaceEventUrl,
    reviewFor,
    seekOffset,
    timelineUrl,
    type NavPlan,
    type RangeManifest,
    type ReviewMarker,
    type ReviewResponse,
    type ShowPageProps,
} from './detail';

type LoadedManifest = RangeManifest & {
    /** The merged range this manifest covers; `-1` when the event falls back to its own playlist. */
    rangeIndex: number;
    /** `startPosition` for a new Hls instance, in seconds. */
    startAt: number;
};

/**
 * The server's detail props, narrowed to what the annotation panels need: the page is the only
 * writer of its own notes and tags, so it also receives the CSRF token and the server's whole tag
 * catalogue for the selector.
 */
type ShowProps = Omit<ShowPageProps, 'notes' | 'tags'> & {
    notes: NoteItem[];
    tags: TagItem[];
    availableTags: TagItem[];
    csrfToken: string;
};

/** How long an idle prefetch may wait before it runs anyway. */
const PREFETCH_TIMEOUT_MS = 2_000;

const ACTION =
    'inline-flex h-8 items-center justify-center gap-2 rounded-control border border-line-strong ' +
    'bg-surface-raised px-2.5 text-xs font-medium whitespace-nowrap text-fg transition-colors ' +
    'hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
    'focus-visible:ring-offset-2 focus-visible:ring-offset-canvas';

const ACTION_BIG =
    'flex min-h-16 flex-col items-center justify-center gap-1 rounded-panel border border-line bg-surface ' +
    'px-2 text-sm font-medium text-fg transition-colors hover:bg-surface-raised ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

const STEP =
    'inline-flex h-12 items-center justify-center gap-1 rounded-panel border border-line-strong ' +
    'bg-surface-raised px-3 text-base font-medium text-fg transition-colors hover:bg-surface-overlay ' +
    'disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none ' +
    'focus-visible:ring-2 focus-visible:ring-accent';

const FOLD = 'group rounded-panel border border-line bg-surface';
const FOLD_SUMMARY =
    'flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 text-base ' +
    'font-medium text-fg marker:hidden';

function formatMoment(epoch: number | null): string {
    return epoch === null ? t('time.inProgress') : formatIntlMoment(epoch);
}

function formatDuration(seconds: number): string {
    return formatIntlDuration(seconds);
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The review page: the event's metadata, the poster/player, and the two ways to move to another
 * event.
 *
 * The visit itself never waits for the NVR: it paints the poster, and the playback body comes from
 * the JSON endpoint (already in flight when the click came from a card, see `warmReview`). From
 * there it is the review surface of PBI 016: one HLS
 * manifest per merged range, in-range moves are a `currentTime` write, and only a range change
 * rebuilds the Hls instance. The URL is replaced, not pushed, so Back leaves the review.
 */
export default function Show(props: ShowProps) {
    const page = usePage();
    const sourceId = () => eventIdFromUrl(page.url);

    // A share link carries the sender's playhead as `?at=<epoch>`. It is consumed by the first
    // manifest that loads: later range switches and Prev/Next must keep their own target instead
    // of jumping back to where the link was opened.
    const initialShareAt = (): number | null => {
        if (typeof window !== 'undefined') {
            const fromLocation = sharedPosition(window.location.href).at;

            if (fromLocation !== null) {
                return fromLocation;
            }
        }

        return sharedPosition(page.url).at;
    };
    let pendingShareAt = initialShareAt();

    // A retry must reach the NVR again, so it drops what the last ten seconds kept.
    const [review, { refetch }] = createResource(sourceId, (id: string, info): Promise<ReviewResponse> => {
        // A live event has no recording to derive; the page already explains that for any failure,
        // so asking the server for a certain 422 would only delay the explanation.
        if (id === props.event.id && props.event.end_time === null) {
            return Promise.reject(new Error(t('show.stillRecording.title')));
        }

        if (info.refetching) {
            forgetReview(id);
        }

        return reviewFor(id);
    });

    const [selected, setSelected] = createSignal<string | null>(null);
    const currentId = () => selected() ?? sourceId();

    const [manifest, setManifest] = createSignal<LoadedManifest | null>(null);
    const [switching, setSwitching] = createSignal(false);
    const [navError, setNavError] = createSignal<string | null>(null);
    const [video, setVideo] = createSignal<HTMLVideoElement | undefined>();
    const [manifestCount, setManifestCount] = createSignal(0);
    const [copyState, setCopyState] = createSignal<'idle' | 'copied' | 'failed'>('idle');

    // Player preferences live in localStorage, like the live layout; PBI 025 unifies them under
    // Settings. A blocked storage simply means the defaults for this visit.
    const storage = (): Storage | null => {
        try {
            return typeof window === 'undefined' ? null : window.localStorage;
        } catch {
            return null;
        }
    };

    // Notes and tags are server state: every signal below starts from the props and, after a write,
    // is rebuilt from what the endpoint stored. The only invented rows are the optimistic ones,
    // and they are removed again when their request fails.
    const [notes, setNotes] = createSignal<NoteItem[]>(
        props.notes.map((note) => ({ ...note, mine: note.mine ?? false })),
    );
    const [attachedTags, setAttachedTags] = createSignal<TagItem[]>(props.tags);
    const [tagCatalogue, setTagCatalogue] = createSignal<TagItem[]>(props.availableTags);
    const [noteDraft, setNoteDraft] = createSignal('');
    const [noteError, setNoteError] = createSignal<string | null>(null);
    const [noteSaving, setNoteSaving] = createSignal(false);
    const [tagError, setTagError] = createSignal<string | null>(null);
    const [tagSaving, setTagSaving] = createSignal(false);
    const [tagChoice, setTagChoice] = createSignal('');
    const [newTagName, setNewTagName] = createSignal('');
    const [newTagColor, setNewTagColor] = createSignal('#8b7cff');
    let draftSequence = 0;

    const freeTags = createMemo(() => availableToAttach(tagCatalogue(), attachedTags()));
    const notesUrl = () => `/api/events/${encodeURIComponent(props.event.id)}/notes`;
    const tagsUrl = () => `/api/events/${encodeURIComponent(props.event.id)}/tags`;

    /** One JSON write with the page's CSRF token; a non-2xx becomes the message the panel shows. */
    const write = async (method: string, url: string, body?: unknown): Promise<unknown> => {
        const response = await fetch(url, {
            method,
            credentials: 'same-origin',
            headers: {
                accept: 'application/json',
                'x-csrf-token': props.csrfToken,
                ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const payload: unknown = await response.json().catch(() => null);

        if (!response.ok) {
            throw new Error(apiErrorMessage(payload, response.status));
        }

        return payload;
    };

    const addNote = async (event: SubmitEvent) => {
        event.preventDefault();

        if (noteSaving()) {
            return;
        }

        const body = noteDraft().trim();

        if (!body) {
            setNoteError(t('show.note.empty'));
            return;
        }

        setNoteError(null);
        setNoteSaving(true);

        const draft = draftNote(--draftSequence, body, Math.floor(Date.now() / 1000));
        setNotes((list) => insertNote(list, draft));
        setNoteDraft('');

        try {
            const payload = (await write('POST', notesUrl(), { body })) as { note?: NoteItem };

            if (!payload?.note) {
                throw new Error(t('show.note.savedWithoutNote'));
            }

            setNotes((list) => resolveNote(list, draft.id, payload.note as NoteItem));
        } catch (failure) {
            setNotes((list) => removeNote(list, draft.id));
            setNoteDraft(body);
            setNoteError(message(failure));
        } finally {
            setNoteSaving(false);
        }
    };

    const deleteNote = async (note: NoteItem) => {
        if (!note.mine || note.pending) {
            return;
        }

        if (
            typeof window !== 'undefined' &&
            !window.confirm(t('show.notes.deleteConfirm'))
        ) {
            return;
        }

        setNoteError(null);
        setNotes((list) => removeNote(list, note.id));

        try {
            await write('DELETE', `${notesUrl()}/${note.id}`);
        } catch (failure) {
            setNotes((list) => insertNote(list, note));
            setNoteError(message(failure));
        }
    };

    const attachTag = async (tag: TagItem) => {
        if (tagSaving()) {
            return;
        }

        setTagError(null);
        setTagSaving(true);
        setTagChoice('');
        setAttachedTags((list) => addTag(list, tag));

        try {
            const payload = (await write('POST', tagsUrl(), { tag_id: tag.id })) as {
                tag?: TagItem;
            };

            if (!payload?.tag) {
                throw new Error(t('show.tag.attachedWithoutTag'));
            }

            setAttachedTags((list) => addTag(list, payload.tag as TagItem));
            setTagCatalogue((list) => addTag(list, payload.tag as TagItem));
        } catch (failure) {
            setAttachedTags((list) => removeTag(list, tag.id));
            setTagError(message(failure));
        } finally {
            setTagSaving(false);
        }
    };

    const attachSelected = () => {
        const tag = freeTags().find((entry) => entry.id === Number(tagChoice()));

        if (tag) {
            void attachTag(tag);
        }
    };

    const createTag = async (event: SubmitEvent) => {
        event.preventDefault();

        if (tagSaving()) {
            return;
        }

        const name = newTagName().trim();
        const color = newTagColor();

        if (!name) {
            setTagError(t('show.tag.nameRequired'));
            return;
        }

        setTagError(null);
        setTagSaving(true);

        const draft: TagItem = { id: --draftSequence, name, color };
        setAttachedTags((list) => addTag(list, draft));
        setNewTagName('');

        try {
            const payload = (await write('POST', tagsUrl(), { name, color })) as {
                tag?: TagItem;
            };

            if (!payload?.tag) {
                throw new Error(t('show.tag.createdWithoutTag'));
            }

            const saved = payload.tag as TagItem;
            setAttachedTags((list) => addTag(removeTag(list, draft.id), saved));
            setTagCatalogue((list) => addTag(list, saved));
        } catch (failure) {
            setAttachedTags((list) => removeTag(list, draft.id));
            setNewTagName(name);
            setTagError(message(failure));
        } finally {
            setTagSaving(false);
        }
    };

    const detachTag = async (tag: TagItem) => {
        setTagError(null);
        setAttachedTags((list) => removeTag(list, tag.id));

        try {
            await write('DELETE', `${tagsUrl()}/${tag.id}`);
        } catch (failure) {
            setAttachedTags((list) => addTag(list, tag));
            setTagError(message(failure));
        }
    };

    const [mode, setModeState] = createSignal<PlaybackMode>(readStoredMode(storage()));
    const [rate, setRate] = createSignal(clampPlaybackRate(readStoredRate(storage())));
    const [muted, setMuted] = createSignal(true);

    const changeMode = (next: PlaybackMode) => {
        setModeState(next);
        storeMode(storage(), next);
    };

    const changeRate = (next: number) => {
        const clamped = clampPlaybackRate(next);

        setRate(clamped);
        storeRate(storage(), clamped);
    };

    /** Set when a range switch should start playing on its own (continuous mode). */
    let autoplay = false;
    /** Wall clock of the previous playback sample; `null` disables crossing detection once. */
    let lastWall: number | null = null;

    const loadedRanges = new Map<number, RangeManifest>();
    const pendingRanges = new Map<number, Promise<RangeManifest | null>>();

    const currentMarker = createMemo<ReviewMarker | null>(() => {
        if (review.error) {
            return null;
        }

        const data = review();

        return data ? markerById(data.markers, currentId()) : null;
    });

    // The header follows the event that is actually playing: an in-range move only knows the
    // marker, so the rest of the row keeps the opened event's values (same camera, same file).
    const shown = createMemo<ReviewMarker>(() => {
        return (
            currentMarker() ?? {
                id: props.event.id,
                label: props.event.label,
                start_time: props.event.start_time,
                end_time: props.event.end_time,
            }
        );
    });

    const playingElsewhere = () => currentId() !== props.event.id;
    // The server builds the path; the page never assembles a Frigate URL of its own.
    const posterUrl = () => props.snapshotUrl || undefined;

    const navPlan = (direction: -1 | 1): NavPlan => {
        if (review.error) {
            return { kind: 'none' };
        }

        const data = review();
        const loaded = manifest();

        if (!data || !loaded) {
            return { kind: 'none' };
        }

        return planNavigation(
            data.markers,
            data.ranges,
            loaded.rangeIndex,
            currentId(),
            direction,
        );
    };

    const prevPlan = createMemo(() => navPlan(-1));
    const nextPlan = createMemo(() => navPlan(1));

    const loadRange = (camera: string, index: number, range: { start: number; end: number }) => {
        const loaded = loadedRanges.get(index);

        if (loaded) {
            return Promise.resolve(loaded);
        }

        const running = pendingRanges.get(index);

        if (running) {
            return running;
        }

        const promise = fetchRangeManifest(camera, range)
            .then((next) => {
                if (next) {
                    loadedRanges.set(index, next);
                }

                return next;
            })
            .finally(() => pendingRanges.delete(index));

        pendingRanges.set(index, promise);

        return promise;
    };

    const prefetch = (data: ReviewResponse, rangeIndex: number, direction: -1 | 1) => {
        const index = rangeIndex + direction;
        const range = data.ranges[index];

        if (!range || loadedRanges.has(index) || pendingRanges.has(index)) {
            return;
        }

        void loadRange(data.camera, index, range).catch(() => undefined);
    };

    let cancelIdle: (() => void) | undefined;

    const whileIdle = (work: () => void) => {
        cancelIdle?.();
        cancelIdle = undefined;

        const idle = (
            window as Window & {
                requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
                cancelIdleCallback?: (handle: number) => void;
            }
        );

        if (typeof idle.requestIdleCallback === 'function') {
            const handle = idle.requestIdleCallback(work, { timeout: PREFETCH_TIMEOUT_MS });
            cancelIdle = () => idle.cancelIdleCallback?.(handle);
            return;
        }

        const timer = setTimeout(work, PREFETCH_TIMEOUT_MS);
        cancelIdle = () => clearTimeout(timer);
    };

    // A new review is a new manifest. In-range moves never touch this effect: they only read
    // `manifest()`, so `src` and `startAt` keep the values of the loaded range.
    createEffect(() => {
        if (review.error) {
            setManifest(null);
            return;
        }

        const data = review();

        if (!data) {
            return;
        }

        const clips = data.timelines.auto ?? [];
        const marker = markerById(data.markers, sourceId());

        setSelected(null);
        setNavError(null);

        if (clips.length === 0) {
            setManifest(null);
            return;
        }

        const sharedAt = pendingShareAt;
        pendingShareAt = null;

        setManifest({
            hlsUrl: data.hlsUrl,
            clips,
            rangeIndex: data.currentRangeIndex ?? -1,
            // A shared link carries the sender's exact playhead; an opened event gets its lead-in.
            startAt:
                sharedAt !== null
                    ? seekOffset(sharedAt, clips)
                    : eventSeek(marker?.start_time ?? data.range.start, clips),
        });
        setManifestCount((count) => count + 1);
    });

    // Warm the neighbouring ranges while the player sits idle, so the first cross-range Next is a
    // source swap instead of a request the reviewer waits for.
    createEffect(() => {
        if (review.error) {
            return;
        }

        const data = review();
        const loaded = manifest();

        if (!data || !loaded || loaded.rangeIndex < 0) {
            return;
        }

        whileIdle(() => {
            prefetch(data, loaded.rangeIndex, 1);
            prefetch(data, loaded.rangeIndex, -1);
        });
    });

    onCleanup(() => cancelIdle?.());

    const seekTo = (marker: ReviewMarker) => {
        const element = video();
        const loaded = manifest();

        if (!element || !loaded) {
            return;
        }

        element.currentTime = eventSeek(marker.start_time, loaded.clips);
    };

    const playTarget = async (target: ReviewMarker, rangeIndex: number) => {
        const data = review();
        const loaded = manifest();

        if (!data || !loaded || switching()) {
            return;
        }

        setNavError(null);

        if (rangeIndex === loaded.rangeIndex) {
            // The whole point: same manifest, one write, no Hls instance and no Inertia visit.
            seekTo(target);
            setSelected(target.id);
            replaceEventUrl(target.id);
            return;
        }

        // A review jump happens while the recording is playing; the new manifest must resume.
        // A Next click while paused keeps the previous behaviour and stays paused.
        const element = video();
        autoplay = element !== undefined && !element.paused;
        setSwitching(true);

        try {
            const next = await loadRange(data.camera, rangeIndex, data.ranges[rangeIndex]);

            if (!next) {
                autoplay = false;
                setNavError(t('show.rangeUnplayable'));
                return;
            }

            setManifest({
                hlsUrl: next.hlsUrl,
                clips: next.clips,
                rangeIndex,
                startAt: eventSeek(target.start_time, next.clips),
            });
            setManifestCount((count) => count + 1);
            setSelected(target.id);
            replaceEventUrl(target.id);
        } catch (error) {
            autoplay = false;
            setNavError(message(error));
        } finally {
            setSwitching(false);
        }
    };

    const go = async (direction: -1 | 1) => {
        if (review.error) {
            return;
        }

        const data = review();
        const loaded = manifest();

        if (!data || !loaded || switching()) {
            return;
        }

        const plan = planNavigation(
            data.markers,
            data.ranges,
            loaded.rangeIndex,
            currentId(),
            direction,
        );

        if (plan.kind === 'none') {
            return;
        }

        if (plan.kind === 'unrecorded') {
            setNavError(
                t('show.unrecorded', {
                    label: plan.event.label,
                    moment: formatMoment(plan.event.start_time),
                }),
            );
            return;
        }

        await playTarget(plan.event, plan.rangeIndex);
    };

    /** Review mode: the next event that actually has a recording, skipping the unrecorded ones. */
    const advanceInReview = (from: ReviewMarker): boolean => {
        const data = review();
        const loaded = manifest();

        if (!data || !loaded) {
            return false;
        }

        const next = nextRecordedEvent(data.markers, data.ranges, from.id);

        if (!next) {
            return false;
        }

        void playTarget(next.event, next.rangeIndex);

        return true;
    };

    /**
     * Continuous mode: at the end of a manifest, load the next merged range. The header follows the
     * first event of that range so the page never describes an event that has already finished.
     */
    const switchRange = async (
        data: ReviewResponse,
        rangeIndex: number,
        range: { start: number; end: number },
        startTime: number,
        playWhenReady = false,
    ) => {
        if (switching()) {
            return;
        }

        autoplay = playWhenReady;
        setSwitching(true);

        try {
            const next = await loadRange(data.camera, rangeIndex, range);

            if (!next) {
                autoplay = false;
                return;
            }

            setManifest({
                hlsUrl: next.hlsUrl,
                clips: next.clips,
                rangeIndex,
                startAt: seekOffset(startTime, next.clips),
            });
            setManifestCount((count) => count + 1);

            const first = data.markers.find(
                (marker) => marker.start_time >= range.start && marker.start_time <= range.end,
            );

            if (first) {
                setSelected(first.id);
                replaceEventUrl(first.id);
            }
        } catch (error) {
            autoplay = false;
            setNavError(message(error));
        } finally {
            setSwitching(false);
        }
    };

    const continueRange = (element: HTMLVideoElement) => {
        const data = review();
        const loaded = manifest();

        if (!data || !loaded) {
            element.pause();
            return;
        }

        const rangeIndex = loaded.rangeIndex + 1;
        const range = data.ranges[rangeIndex];

        if (!range) {
            element.pause();
            return;
        }

        void switchRange(data, rangeIndex, range, range.start, true);
    };

    const applyModeAction = (
        element: HTMLVideoElement,
        action: ModeAction,
        event: ReviewMarker | null,
    ) => {
        switch (action.kind) {
            case 'pause':
                element.pause();
                return;
            case 'replay': {
                const loaded = manifest();

                if (!loaded) {
                    element.pause();
                    return;
                }

                element.currentTime = seekOffset(action.at, loaded.clips);
                void Promise.resolve(element.play()).catch(() => undefined);
                return;
            }
            case 'next-event':
                if (!event || !advanceInReview(event)) {
                    element.pause();
                }
                return;
            default:
                return;
        }
    };

    const evaluateMode = (element: HTMLVideoElement) => {
        const marker = currentMarker();
        const loaded = manifest();

        if (!marker || !loaded || element.paused) {
            lastWall = null;
            return;
        }

        const wall = wallTime(element.currentTime * 1000, loaded.clips);
        const previous = lastWall;
        // In Continuous mode the playhead drifts past `selected`; the mode must act on the event
        // that is actually playing, not on the one the page was opened for.
        const event = playingEventAt(review()?.markers ?? [], wall) ?? marker;

        lastWall = wall;
        applyModeAction(
            element,
            modeActionAt({
                mode: mode(),
                current: wall,
                previous,
                event,
            }),
            event,
        );
    };

    const handleEnd = (element: HTMLVideoElement) => {
        if (mode() === 'continuous') {
            continueRange(element);
            return;
        }

        const loaded = manifest();
        const wall = loaded ? wallTime(element.currentTime * 1000, loaded.clips) : Number.NaN;
        const event =
            playingEventAt(review()?.markers ?? [], wall) ?? currentMarker();

        applyModeAction(element, mediaEndAction(mode(), event ?? undefined), event);
    };

    createEffect(() => {
        const element = video();

        if (!element) {
            return;
        }

        const onTimeUpdate = () => evaluateMode(element);
        const onEnded = () => handleEnd(element);

        element.addEventListener('timeupdate', onTimeUpdate);
        element.addEventListener('ended', onEnded);

        onCleanup(() => {
            element.removeEventListener('timeupdate', onTimeUpdate);
            element.removeEventListener('ended', onEnded);
        });
    });

    // A new event, manifest or mode invalidates the previous sample: no stale crossing.
    createEffect(() => {
        currentId();
        manifest();
        mode();
        lastWall = null;
    });

    const openTimeline = () => {
        router.visit(timelineUrl(props.event.camera, props.event.start_time, props.event.id));
    };

    /** The wall clock the player is showing, or the event start before the player is ready. */
    const sharePosition = (): number => {
        const element = video();
        const loaded = manifest();

        if (element && loaded) {
            const wall = wallTime(element.currentTime * 1000, loaded.clips);

            if (Number.isFinite(wall) && wall > 0) {
                return Math.floor(wall);
            }
        }

        return Math.floor(shown().start_time);
    };

    /** On a phone the native share sheet is the share button; elsewhere it copies the link. */
    const shareEvent = async () => {
        const url = new URL(shareUrl(currentId(), sharePosition()), window.location.origin).toString();

        if (typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches) {
            try {
                await navigator.share({ url, title: labelName(shown().label) });
                return;
            } catch (failure) {
                if (failure instanceof DOMException && failure.name === 'AbortError') {
                    return;
                }
            }
        }

        await copyLink();
    };

    const copyLink = async () => {
        try {
            const url = new URL(shareUrl(currentId(), sharePosition()), window.location.origin);

            await navigator.clipboard.writeText(url.toString());
            setCopyState('copied');
        } catch {
            setCopyState('failed');
        }
    };

    const togglePlayback = (element: HTMLVideoElement) => {
        if (!element.paused) {
            element.pause();
            return;
        }

        void Promise.resolve(element.play()).catch(() => undefined);
    };

    const toggleFullscreen = () => {
        if (document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => undefined);
            return;
        }

        const surface = video()?.closest('[data-player-surface]');

        if (surface instanceof HTMLElement) {
            void surface.requestFullscreen?.().catch(() => undefined);
        }
    };

    const runShortcut = (shortcut: Shortcut) => {
        const element = video();

        switch (shortcut.kind) {
            case 'toggle-play':
                if (element) {
                    togglePlayback(element);
                }
                return;
            case 'seek':
                if (element) {
                    seekMedia(element, shortcut.seconds);
                }
                return;
            case 'step-frame':
                if (element) {
                    stepFrame(element, shortcut.direction);
                }
                return;
            case 'previous-event':
                void go(-1);
                return;
            case 'next-event':
                void go(1);
                return;
            case 'toggle-fullscreen':
                toggleFullscreen();
                return;
            case 'toggle-mute':
                setMuted((current) => !current);
                return;
            case 'set-rate':
                changeRate(shortcut.rate);
                return;
        }
    };

    onMount(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented) {
                return;
            }

            const target = event.target as HTMLElement | null;
            const shortcut = shortcutFor(event);

            if (shortcut) {
                if (event.repeat && !allowsRepeat(shortcut)) {
                    return;
                }

                // The player performs its own seeks while its group has focus and the scrubber
                // owns arrows while the slider does; everything else works page-wide, including
                // over a focused player control. Space on a button stays the button's.
                const playerOwned =
                    shortcut.kind === 'seek' || shortcut.kind === 'step-frame';

                if (playerOwned && target?.closest('[data-player]')) {
                    return;
                }

                // Space on a focused button activates that button; it must not also toggle play.
                if (shortcut.kind === 'toggle-play' && target?.closest('button, a[href]')) {
                    return;
                }

                event.preventDefault();
                runShortcut(shortcut);
                return;
            }

            if (target?.closest('[data-player]')) {
                return;
            }

            const key = event.key.toLowerCase();

            if (key === 't') {
                event.preventDefault();
                openTimeline();
                return;
            }

            if (key === 'c') {
                event.preventDefault();
                void copyLink();
            }
        };

        window.addEventListener('keydown', onKeyDown);
        onCleanup(() => window.removeEventListener('keydown', onKeyDown));
    });

    const position = createMemo(() => {
        if (review.error) {
            return null;
        }

        const data = review();

        if (!data) {
            return null;
        }

        const index = data.markers.findIndex((marker) => marker.id === currentId());

        return index === -1 ? null : { index: index + 1, total: data.markers.length };
    });

    const rangePosition = createMemo(() => {
        if (review.error) {
            return null;
        }

        const data = review();
        const loaded = manifest();

        if (!data || !loaded || loaded.rangeIndex < 0) {
            return null;
        }

        return { index: loaded.rangeIndex + 1, total: data.ranges.length };
    });

    return (
        <AppLayout stickyHeader={false}>
            <section class="space-y-4">
                <div class="space-y-2">
                    <Link
                        href="/events"
                        class="-ml-2 inline-flex min-h-11 items-center gap-1 rounded-control px-2 text-base text-fg-muted hover:text-fg"
                    >
                        <Icon name="chevronLeft" class="size-5" />
                        {t('nav.events')}
                    </Link>

                    <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <h1 class="text-2xl font-semibold tracking-tight text-fg">
                            {labelName(shown().label)}
                        </h1>
                        <p class="text-base text-fg-muted">
                            {formatFriendlyMoment(shown().start_time)} · {props.event.camera}
                            <When when={shown().end_time !== null}>
                                {' · '}
                                {formatDuration((shown().end_time ?? shown().start_time) - shown().start_time)}
                            </When>
                        </p>
                        <When when={shown().end_time === null}>
                            <Badge tone="warning">{t('show.inProgress')}</Badge>
                        </When>
                        <When when={props.event.false_positive}>
                            <Badge tone="danger">{t('show.falsePositive')}</Badge>
                        </When>
                    </div>
                </div>

                <div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
                    {/* Sticky on a phone so the recording stays visible while the metadata scrolls. */}
                    <div
                        class="contents lg:block lg:space-y-3"
                        data-player="true"
                    >
                        {/* A live event has no review playback yet; that is a state, not a failure. */}
                        <When
                            when={review.error}
                            fallback={
                                <When
                                    when={review()}
                                    fallback={
                                        // The snapshot is already on screen while the manifest is derived.
                                        <div class="relative" aria-busy="true">
                                            <Poster
                                                src={posterUrl()}
                                                alt={t('show.snapshotAlt', {
                                                    camera: props.event.camera,
                                                    label: props.event.label,
                                                })}
                                            />
                                            <div
                                                class="pointer-events-none absolute inset-0 grid place-items-center bg-canvas/30"
                                                role="status"
                                            >
                                                <span class="sr-only">{t('show.player.loading')}</span>
                                                <span
                                                    aria-hidden="true"
                                                    class="size-8 animate-spin rounded-full border-2 border-line-strong border-t-accent"
                                                />
                                            </div>
                                        </div>
                                    }
                                >
                                    {(data) => (
                                        <When
                                            when={manifest()}
                                            fallback={
                                                <div class="space-y-3">
                                                    <Poster
                                                        src={posterUrl()}
                                                        alt={t('show.snapshotAlt', {
                                                            camera: props.event.camera,
                                                            label: props.event.label,
                                                        })}
                                                    />
                                                    <EmptyState
                                                        title={t('show.noRecording.title')}
                                                        description={t('show.noRecording.description')}
                                                    />
                                                </div>
                                            }
                                        >
                                            {(loaded) => (
                                                <div
                                                    class="contents lg:block lg:space-y-3"
                                                    data-event-id={currentId()}
                                                    data-range-index={loaded().rangeIndex}
                                                    data-manifest-switches={manifestCount()}
                                                >
                                                    {/* Only the player pins to the top of a phone screen: it is a
                                                        direct child of the page grid (its wrappers are `contents`),
                                                        so it stays pinned for the whole page. */}
                                                    <HlsPlayer
                                                        class="sticky top-0 z-20 shadow-panel lg:static lg:shadow-none"
                                                        src={loaded().hlsUrl}
                                                        startAt={loaded().startAt}
                                                        poster={posterUrl()}
                                                        rate={rate()}
                                                        onRateChange={changeRate}
                                                        muted={muted()}
                                                        onMutedChange={setMuted}
                                                        onReady={(element) => {
                                                            setVideo(element);

                                                            // Opening an event starts it, muted: the browser allows that
                                                            // without a tap, and the sound is one button away.
                                                            autoplay = false;
                                                            void Promise.resolve(element.play()).catch(
                                                                () => undefined,
                                                            );
                                                        }}
                                                    >
                                                        <Scrubber
                                                            video={video()}
                                                            clips={loaded().clips}
                                                            camera={data().camera}
                                                            markers={data().markers}
                                                        />
                                                    </HlsPlayer>

                                                    <div class="grid grid-cols-2 gap-2">
                                                        <button
                                                            type="button"
                                                            class={STEP}
                                                            disabled={
                                                                switchDisabled(prevPlan()) || switching()
                                                            }
                                                            onClick={() => void go(-1)}
                                                        >
                                                            <Icon name="chevronLeft" class="size-5" />
                                                            {t('show.earlier')}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            class={STEP}
                                                            disabled={
                                                                switchDisabled(nextPlan()) || switching()
                                                            }
                                                            onClick={() => void go(1)}
                                                        >
                                                            {t('show.later')}
                                                            <Icon name="chevronRight" class="size-5" />
                                                        </button>
                                                    </div>

                                                    <div class="flex flex-wrap items-center gap-2">
                                                        <When when={switching()}>
                                                            <span class="text-xs text-fg-subtle" role="status">
                                                                {t('show.loadingRange')}
                                                            </span>
                                                        </When>

                                                        <When when={rangePosition()}>
                                                            {(at) => (
                                                                <span class="ml-auto text-2xs text-fg-subtle">
                                                                    {t('show.rangePosition', {
                                                                        index: at().index,
                                                                        total: at().total,
                                                                    })}
                                                                    <When
                                                                        when={
                                                                            data().ranges[loaded().rangeIndex]
                                                                        }
                                                                    >
                                                                        {(range) => (
                                                                            <>
                                                                                {' · '}
                                                                                {formatDuration(
                                                                                    range().end -
                                                                                        range().start,
                                                                                )}
                                                                            </>
                                                                        )}
                                                                    </When>
                                                                </span>
                                                            )}
                                                        </When>
                                                    </div>

                                                    <When when={navError()}>
                                                        {(failure) => (
                                                            <p
                                                                class="rounded-control border border-warning/40 bg-warning/8 px-3 py-2 text-xs text-fg-muted"
                                                                role="status"
                                                            >
                                                                {failure()}
                                                            </p>
                                                        )}
                                                    </When>

                                                    {/* Review modes, hints and the stream URL are for people who
                                                        tune playback; everyone else just presses play. */}
                                                    <details class="group rounded-panel border border-line bg-surface">
                                                        <summary class="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 text-sm font-medium text-fg-muted marker:hidden">
                                                            {t('show.playbackOptions')}
                                                            <span aria-hidden="true" class="transition-transform group-open:rotate-90">
                                                                ›
                                                            </span>
                                                        </summary>
                                                        <div class="space-y-3 border-t border-line p-4">
                                                            <div
                                                                class="flex flex-wrap items-center gap-2"
                                                                role="group"
                                                                aria-label={t('show.playbackMode')}
                                                            >
                                                                <span class="mr-1 text-sm text-fg-subtle">
                                                                    {t('show.mode')}
                                                                </span>
                                                                <For each={PLAYBACK_MODES}>
                                                                    {(value) => (
                                                                        <Button
                                                                            size="sm"
                                                                            variant={
                                                                                mode() === value
                                                                                    ? 'primary'
                                                                                    : 'secondary'
                                                                            }
                                                                            aria-pressed={
                                                                                mode() === value ? 'true' : 'false'
                                                                            }
                                                                            title={t(MODE_INFO[value].description)}
                                                                            onClick={() => changeMode(value)}
                                                                        >
                                                                            {t(MODE_INFO[value].label)}
                                                                        </Button>
                                                                    )}
                                                                </For>
                                                            </div>
                                                            <p class="text-sm text-fg-muted">
                                                                {t(MODE_INFO[mode()].description)}
                                                            </p>
                                                            <p class="text-sm text-fg-subtle">
                                                                {t('show.buttonsHint')}
                                                            </p>
                                                            <p class="text-sm text-fg-subtle">
                                                                {t('show.shortcutsHint')}
                                                            </p>
                                                            <p class="font-mono text-2xs break-all text-fg-subtle">
                                                                {data().hlsUrl}
                                                            </p>
                                                        </div>
                                                    </details>
                                                </div>
                                            )}
                                        </When>
                                    )}
                                </When>
                            }
                        >
                            {(failure) => (
                                <When
                                    when={props.event.end_time === null}
                                    fallback={
                                        <ErrorState
                                            title={t('show.playerMissing.title')}
                                            message={message(failure())}
                                            onRetry={() => void refetch()}
                                            retryLabel={t('common.retry')}
                                        />
                                    }
                                >
                                    <div class="space-y-3">
                                        <Poster
                                            src={posterUrl()}
                                            alt={t('show.snapshotAlt', {
                                                camera: props.event.camera,
                                                label: props.event.label,
                                            })}
                                        />
                                        <EmptyState
                                            title={t('show.stillRecording.title')}
                                            description={t('show.stillRecording.description')}
                                        />
                                    </div>
                                </When>
                            )}
                        </When>
                    </div>

                    <aside class="space-y-4">
                        <When when={playingElsewhere()}>
                            <div class="flex flex-wrap items-center gap-2 rounded-panel border border-warning/40 bg-warning/8 px-3 py-2">
                                <Badge tone="warning">{t('show.playingAhead.title')}</Badge>
                                <p class="text-xs text-fg-muted">
                                    {t('show.playingAhead.detail')}
                                </p>
                                <Link
                                    href={eventUrl(currentId())}
                                    replace
                                    class="ml-auto rounded-control border border-line-strong px-2 py-1 text-2xs text-fg hover:bg-surface-overlay"
                                >
                                    {t('show.playingAhead.open')}
                                </Link>
                            </div>
                        </When>

                        {/* The three things a family member does after watching. */}
                        <div class="grid grid-cols-3 gap-2" role="group" aria-label={t('show.actions')}>
                            <button type="button" class={ACTION_BIG} onClick={() => void shareEvent()}>
                                <Icon name={copyState() === 'copied' ? 'check' : 'share'} />
                                {copyState() === 'copied' ? t('show.shared') : t('show.share')}
                            </button>

                            <When
                                when={props.event.has_clip ? props.clipUrl : null}
                                fallback={
                                    <span class={cx(ACTION_BIG, 'pointer-events-none opacity-40')} aria-disabled="true">
                                        <Icon name="download" />
                                        {t('show.download')}
                                    </span>
                                }
                            >
                                {(clip) => (
                                    <a
                                        href={clip()}
                                        download={clipFileName(props.event.camera, props.event.start_time)}
                                        title={t('show.downloadClip.title')}
                                        class={ACTION_BIG}
                                    >
                                        <Icon name="download" />
                                        {t('show.download')}
                                    </a>
                                )}
                            </When>

                            <Link
                                href={timelineUrl(props.event.camera, props.event.start_time, props.event.id)}
                                class={ACTION_BIG}
                            >
                                <Icon name="timeline" />
                                {t('show.timeline')}
                            </Link>
                        </div>

                        <p class="text-sm text-fg-muted empty:hidden" role="status">
                            <When when={copyState() === 'failed'}>{t('show.copyFailed')}</When>
                        </p>

                        <details class={FOLD}>
                            <summary class={FOLD_SUMMARY}>
                                {t('show.details')}
                                <span aria-hidden="true" class="transition-transform group-open:rotate-90">›</span>
                            </summary>
                            <div class="space-y-4 border-t border-line p-4">
                                <EventMeta event={props.event} />
                                <div class="flex flex-wrap items-center gap-3 border-t border-line pt-3">
                                    <a
                                        href={`/api/events/${encodeURIComponent(props.event.id)}/export`}
                                        download=""
                                        title={t('show.exportJson.title')}
                                        class={ACTION}
                                    >
                                        {t('show.exportJson')}
                                    </a>
                                    <p class="text-sm text-fg-subtle">{t('show.exportJson.detail')}</p>
                                </div>
                            </div>
                        </details>

                        <details class={FOLD} open={attachedTags().length > 0 || notes().length > 0}>
                            <summary class={FOLD_SUMMARY}>
                                {t('show.notesAndTags')}
                                <span aria-hidden="true" class="transition-transform group-open:rotate-90">›</span>
                            </summary>
                            <div class="space-y-4 border-t border-line p-4">
                        <section>
                            <h2 class="mb-3 text-sm font-semibold text-fg">
                                {t('show.tags.title')}
                            </h2>

                            <When
                                when={attachedTags().length > 0}
                                fallback={
                                    <p class="text-xs text-fg-subtle">{t('show.tags.empty')}</p>
                                }
                            >
                                <ul class="flex flex-wrap gap-1.5">
                                    <For each={attachedTags()}>
                                        {(tag) => (
                                            <li class="inline-flex items-center gap-1">
                                                <Badge
                                                    tone="neutral"
                                                    style={
                                                        tag.color
                                                            ? {
                                                                  color: tag.color,
                                                                  'border-color': tag.color,
                                                              }
                                                            : undefined
                                                    }
                                                >
                                                    {tag.name}
                                                </Badge>
                                                <button
                                                    type="button"
                                                    title={t('show.tags.remove', { name: tag.name })}
                                                    aria-label={t('show.tags.remove', { name: tag.name })}
                                                    class="h-5 w-5 rounded-pill text-2xs text-fg-subtle hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                                    onClick={() => void detachTag(tag)}
                                                >
                                                    ×
                                                </button>
                                            </li>
                                        )}
                                    </For>
                                </ul>
                            </When>

                            <div class="mt-3 flex items-end gap-2">
                                <label for="event-tag" class="block min-w-0 flex-1 text-2xs font-medium text-fg-muted">
                                    {t('show.tags.addExisting')}
                                    <Select
                                        id="event-tag"
                                        class="mt-1"
                                        value={tagChoice()}
                                        disabled={freeTags().length === 0 || tagSaving()}
                                        onChange={(event) => setTagChoice(event.currentTarget.value)}
                                    >
                                        <option value="">
                                            {freeTags().length === 0
                                                ? t('show.tags.allAttached')
                                                : t('show.tags.choose')}
                                        </option>
                                        <For each={freeTags()}>
                                            {(tag) => <option value={tag.id}>{tag.name}</option>}
                                        </For>
                                    </Select>
                                </label>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={!tagChoice() || tagSaving()}
                                    onClick={attachSelected}
                                >
                                    {t('show.tags.attach')}
                                </Button>
                            </div>

                            <form class="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => void createTag(event)}>
                                <label for="event-new-tag" class="block min-w-0 flex-1 text-2xs font-medium text-fg-muted">
                                    {t('show.tags.new')}
                                    <Input
                                        id="event-new-tag"
                                        class="mt-1"
                                        maxLength={64}
                                        placeholder={t('show.tags.newHint')}
                                        value={newTagName()}
                                        onInput={(event) => setNewTagName(event.currentTarget.value)}
                                    />
                                </label>
                                <label for="event-tag-color" class="text-2xs font-medium text-fg-muted">
                                    {t('show.tags.colour')}
                                    <input
                                        id="event-tag-color"
                                        type="color"
                                        class="mt-1 block h-9 w-12 cursor-pointer rounded-control border border-line bg-surface-raised"
                                        value={newTagColor()}
                                        onInput={(event) => setNewTagColor(event.currentTarget.value)}
                                    />
                                </label>
                                <Button type="submit" size="sm" disabled={tagSaving()}>
                                    {t('show.tags.create')}
                                </Button>
                            </form>

                            <When when={tagError()}>
                                {(failure) => (
                                    <p class="mt-2 text-xs text-danger" role="alert">
                                        {failure()}
                                    </p>
                                )}
                            </When>

                            <p class="mt-2 text-2xs text-fg-subtle">
                                {t('show.tags.detail')}
                            </p>
                        </section>

                        <section class="border-t border-line pt-4">
                            <h2 class="mb-3 text-sm font-semibold text-fg">
                                {t('show.notes.title')}
                            </h2>

                            <When
                                when={notes().length > 0}
                                fallback={
                                    <p class="text-xs text-fg-subtle">
                                        {t('show.notes.empty')}
                                    </p>
                                }
                            >
                                <ul class="space-y-2">
                                    <For each={notes()}>
                                        {(note) => (
                                            <li class="rounded-control border border-line bg-surface-raised px-3 py-2">
                                                <p class="text-xs whitespace-pre-wrap text-fg">
                                                    {note.body}
                                                </p>
                                                <div class="mt-1 flex items-center gap-2">
                                                    <p class="text-2xs text-fg-subtle">
                                                        {formatMoment(note.createdAt)}
                                                        {note.pending ? ` · ${t('show.notes.saving')}` : ''}
                                                    </p>
                                                    <When when={note.mine && !note.pending}>
                                                        <button
                                                            type="button"
                                                            class="ml-auto text-2xs font-medium text-danger hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                                            onClick={() => void deleteNote(note)}
                                                        >
                                                            {t('show.notes.delete')}
                                                        </button>
                                                    </When>
                                                </div>
                                            </li>
                                        )}
                                    </For>
                                </ul>
                            </When>

                            <form class="mt-3 space-y-2" onSubmit={(event) => void addNote(event)}>
                                <label for="event-note" class="block text-2xs font-medium text-fg-muted">
                                    {t('show.notes.add')}
                                </label>
                                <textarea
                                    id="event-note"
                                    rows={3}
                                    maxLength={4000}
                                    placeholder={t('show.notes.hint')}
                                    class="block w-full resize-y rounded-control border border-line bg-surface-raised px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                                    value={noteDraft()}
                                    onInput={(event) => setNoteDraft(event.currentTarget.value)}
                                />
                                <div class="flex items-center gap-2">
                                    <Button type="submit" size="sm" disabled={noteSaving()}>
                                        {t('show.notes.save')}
                                    </Button>
                                    <span class="ml-auto text-2xs text-fg-subtle">
                                        {noteDraft().length}/4000
                                    </span>
                                </div>
                            </form>

                            <When when={noteError()}>
                                {(failure) => (
                                    <p class="mt-2 text-xs text-danger" role="alert">
                                        {failure()}
                                    </p>
                                )}
                            </When>

                            <p class="mt-2 text-2xs text-fg-subtle">
                                {t('show.notes.detail')}
                            </p>
                        </section>
                            </div>
                        </details>

                        <p class="hidden text-xs text-fg-subtle lg:block">
                            {t('show.pageKeys')}
                        </p>
                    </aside>
                </div>
            </section>
        </AppLayout>
    );
}

/** A neighbouring event's page, with a real href so the link can be copied or opened cold. */
function NeighborLink(props: { direction: 'prev' | 'next'; neighbor: ReviewMarker | null }) {
    const side = () => (props.direction === 'prev' ? t('show.neighbor.previous') : t('show.neighbor.next'));

    return (
        <When
            when={props.neighbor}
            fallback={
                <span
                    class="rounded-control border border-line px-3 py-1.5 text-xs text-fg-subtle"
                    aria-disabled="true"
                >
                    {side()}
                </span>
            }
        >
            {(neighbor) => (
                <Link
                    href={eventUrl(neighbor().id)}
                    replace
                    title={t('show.neighbor.open', {
                        label: neighbor().label,
                        moment: formatMoment(neighbor().start_time),
                    })}
                    class="rounded-control border border-line-strong bg-surface-raised px-3 py-1.5 text-xs text-fg hover:bg-surface-overlay"
                >
                    {props.direction === 'prev' ? '←' : '→'} {neighbor().label} ·{' '}
                    {formatMoment(neighbor().start_time)}
                </Link>
            )}
        </When>
    );
}

/** The detected frame, used when there is no recording to put in the player. */
function Poster(props: { src: string | undefined; alt: string }) {
    const [failed, setFailed] = createSignal(false);

    return (
        <div class="overflow-hidden rounded-panel border border-line bg-black">
            <When
                when={props.src && !failed()}
                fallback={
                    <div class="grid aspect-video w-full place-items-center bg-surface text-xs text-fg-subtle">
                        {t('show.noSnapshot')}
                    </div>
                }
            >
                <img
                    src={props.src}
                    alt={props.alt}
                    class="aspect-video w-full object-contain"
                    onError={() => setFailed(true)}
                />
            </When>
        </div>
    );
}

/** Only the ends of the list and an unrecorded neighbour disable a button. */
function switchDisabled(plan: NavPlan): boolean {
    return plan.kind === 'none' || plan.kind === 'unrecorded';
}
