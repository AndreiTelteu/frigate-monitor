import { router } from 'inertia-adapter-solid';
import { createSignal, For, Show } from 'solid-js';

import Button from '../../components/ui/Button';
import Dialog from '../../components/ui/Dialog';
import Input from '../../components/ui/Input';
import Select from '../../components/ui/Select';
import type { CameraOption, LabelCount, Sort } from '../../lib/events';
import {
    deleteView,
    findView,
    removeView,
    saveView,
    savedViewUrl,
    updateView,
    upsertView,
    urlFilters,
    type SavedView,
} from '../../lib/views';

import { isDraftEmpty, toggleCamera, type FilterDraft } from './filters';

export type FilterBarProps = {
    draft: FilterDraft;
    cameras: CameraOption[];
    labels: string[];
    labelCounts: LabelCount[];
    onChange: (next: FilterDraft) => void;
    onReset: () => void;
    /** The caller's saved views, loaded with the page. */
    savedViews: SavedView[];
    /** The query the current filter draft stands for; saving stores exactly what a visit would send. */
    query: string;
    csrfToken: string;
};

const LABEL = 'text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase';
const FIELD = 'space-y-1.5';

const SORTS: Array<{ value: Sort; label: string }> = [
    { value: 'date_desc', label: 'Newest first' },
    { value: 'date_asc', label: 'Oldest first' },
    { value: 'score_desc', label: 'Highest score' },
    { value: 'score_asc', label: 'Lowest score' },
];

function countFor(counts: LabelCount[], label: string): number | undefined {
    return counts.find((entry) => entry.label === label)?.count;
}

export default function FilterBar(props: FilterBarProps) {
    const patch = (values: Partial<FilterDraft>) => props.onChange({ ...props.draft, ...values });

    const [views, setViews] = createSignal<SavedView[]>([...props.savedViews]);
    const [selected, setSelected] = createSignal('');
    const [editor, setEditor] = createSignal<'save' | 'rename' | null>(null);
    const [name, setName] = createSignal('');
    const [replaceTarget, setReplaceTarget] = createSignal<SavedView | null>(null);
    const [pendingDelete, setPendingDelete] = createSignal<SavedView | null>(null);
    const [notice, setNotice] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);

    const selectedView = () => views().find((view) => String(view.id) === selected());

    const applyView = (view: SavedView) => {
        setSelected(String(view.id));
        router.get(savedViewUrl(view), {}, {
            only: ['filters', 'firstPage', 'counts', 'filterError'],
            preserveState: true,
            replace: true,
        });
    };

    const openEditor = (mode: 'save' | 'rename') => {
        setEditor(mode);
        setName(mode === 'rename' ? (selectedView()?.name ?? '') : '');
        setReplaceTarget(null);
        setNotice(null);
    };

    const closeEditor = () => {
        setEditor(null);
        setReplaceTarget(null);
        setNotice(null);
    };

    const submit = async (event: SubmitEvent) => {
        event.preventDefault();

        const value = name().trim();

        if (!value) {
            setNotice('A name is required.');
            return;
        }

        const mode = editor();

        setBusy(true);

        try {
            if (mode === 'rename') {
                const view = selectedView();

                if (!view) {
                    return;
                }

                if (findView(views(), value, view.id)) {
                    setNotice(`A view named “${value}” already exists.`);
                    return;
                }

                const saved = await updateView(view.id, { name: value }, props.csrfToken);

                setViews(upsertView(views(), saved));
                setSelected(String(saved.id));
            } else {
                const existing = findView(views(), value);

                if (existing && replaceTarget()?.id !== existing.id) {
                    setReplaceTarget(existing);
                    setNotice(
                        `“${existing.name}” already exists. Replace its filters with the current ones?`,
                    );
                    return;
                }

                const saved = existing
                    ? await updateView(
                          existing.id,
                          { name: value, filters: urlFilters(props.query) },
                          props.csrfToken,
                      )
                    : await saveView(value, urlFilters(props.query), props.csrfToken);

                setViews(upsertView(views(), saved));
                setSelected(String(saved.id));
            }

            closeEditor();
        } catch (failure) {
            setNotice(failure instanceof Error ? failure.message : String(failure));
        } finally {
            setBusy(false);
        }
    };

    const confirmDelete = async () => {
        const view = pendingDelete();

        if (!view) {
            return;
        }

        setBusy(true);

        try {
            await deleteView(view.id, props.csrfToken);
            setViews(removeView(views(), view.id));

            if (selected() === String(view.id)) {
                setSelected('');
            }

            setPendingDelete(null);
        } catch (failure) {
            setNotice(failure instanceof Error ? failure.message : String(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <form
                aria-label="Event filters"
                class="space-y-4 rounded-panel border border-line bg-surface/60 p-4"
                onSubmit={(event) => event.preventDefault()}
            >
                <div class="flex flex-wrap items-end gap-3">
                    <div class={`${FIELD} min-w-[14rem] flex-1`}>
                        <label class={LABEL} for="events-saved-view">
                            Saved view
                        </label>
                        <Select
                            id="events-saved-view"
                            value={selected()}
                            onChange={(event) => {
                                const view = views().find(
                                    (entry) => String(entry.id) === event.currentTarget.value,
                                );

                                if (view) {
                                    applyView(view);
                                } else {
                                    setSelected('');
                                }
                            }}
                        >
                            <option value="">Apply a saved view…</option>
                            <For each={views()}>
                                {(view) => <option value={String(view.id)}>{view.name}</option>}
                            </For>
                        </Select>
                    </div>

                    <Button variant="secondary" size="sm" onClick={() => openEditor('save')}>
                        Save current view
                    </Button>

                    <Show when={selectedView()}>
                        {(view) => (
                            <>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => openEditor('rename')}
                                >
                                    Rename
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                        setNotice(null);
                                        setPendingDelete(view());
                                    }}
                                >
                                    Delete
                                </Button>
                            </>
                        )}
                    </Show>

                    <Show when={notice() && editor() === null && pendingDelete() === null}>
                        <p class="text-xs text-danger" role="status">
                            {notice()}
                        </p>
                    </Show>
                </div>

                <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <fieldset class={`${FIELD} sm:col-span-2`}>
                    <legend class={LABEL}>Camera</legend>
                    <div class="flex flex-wrap gap-1.5">
                        <Show
                            when={props.cameras.length > 0}
                            fallback={<p class="text-xs text-fg-subtle">No cameras synced yet.</p>}
                        >
                            <For each={props.cameras}>
                                {(camera) => {
                                    const selected = () => props.draft.cameras.includes(camera.name);

                                    return (
                                        <Button
                                            size="sm"
                                            variant={selected() ? 'primary' : 'secondary'}
                                            aria-pressed={selected() ? 'true' : 'false'}
                                            onClick={() =>
                                                props.onChange(toggleCamera(props.draft, camera.name))
                                            }
                                        >
                                            {camera.friendlyName ?? camera.name}
                                        </Button>
                                    );
                                }}
                            </For>
                        </Show>
                    </div>
                </fieldset>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-label">
                        Label
                    </label>
                    <Select
                        id="events-filter-label"
                        value={props.draft.labels}
                        onChange={(event) => patch({ labels: event.currentTarget.value })}
                    >
                        <option value="">Any label</option>
                        <For each={props.labels}>
                            {(label) => (
                                <option value={label}>
                                    {countFor(props.labelCounts, label) === undefined
                                        ? label
                                        : `${label} (${countFor(props.labelCounts, label)})`}
                                </option>
                            )}
                        </For>
                    </Select>
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-sub-label">
                        Sub-label
                    </label>
                    <Input
                        id="events-filter-sub-label"
                        type="text"
                        autocomplete="off"
                        placeholder="alice, delivery van"
                        value={props.draft.subLabels}
                        onChange={(event) => patch({ subLabels: event.currentTarget.value })}
                    />
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-zone">
                        Zone
                    </label>
                    <Input
                        id="events-filter-zone"
                        type="text"
                        autocomplete="off"
                        placeholder="driveway, garden"
                        value={props.draft.zones}
                        onChange={(event) => patch({ zones: event.currentTarget.value })}
                    />
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-after">
                        From
                    </label>
                    <Input
                        id="events-filter-after"
                        step="1"
                        type="datetime-local"
                        value={props.draft.after}
                        onChange={(event) => patch({ after: event.currentTarget.value })}
                    />
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-before">
                        To
                    </label>
                    <Input
                        id="events-filter-before"
                        step="1"
                        type="datetime-local"
                        value={props.draft.before}
                        onChange={(event) => patch({ before: event.currentTarget.value })}
                    />
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-min-score">
                        Min score
                    </label>
                    <Input
                        id="events-filter-min-score"
                        type="number"
                        min="0"
                        max="1"
                        step="0.01"
                        inputmode="decimal"
                        placeholder="0.00"
                        value={props.draft.minScore}
                        onChange={(event) => patch({ minScore: event.currentTarget.value })}
                    />
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-max-score">
                        Max score
                    </label>
                    <Input
                        id="events-filter-max-score"
                        type="number"
                        min="0"
                        max="1"
                        step="0.01"
                        inputmode="decimal"
                        placeholder="1.00"
                        value={props.draft.maxScore}
                        onChange={(event) => patch({ maxScore: event.currentTarget.value })}
                    />
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-has-clip">
                        Clip
                    </label>
                    <Select
                        id="events-filter-has-clip"
                        value={props.draft.hasClip}
                        onChange={(event) =>
                            patch({ hasClip: event.currentTarget.value as FilterDraft['hasClip'] })
                        }
                    >
                        <option value="">Any</option>
                        <option value="true">Has clip</option>
                        <option value="false">Snapshot only</option>
                    </Select>
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-in-progress">
                        State
                    </label>
                    <Select
                        id="events-filter-in-progress"
                        value={props.draft.inProgress}
                        onChange={(event) =>
                            patch({
                                inProgress: event.currentTarget.value as FilterDraft['inProgress'],
                            })
                        }
                    >
                        <option value="">Any</option>
                        <option value="true">In progress</option>
                        <option value="false">Finished</option>
                    </Select>
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-sort">
                        Sort
                    </label>
                    <Select
                        id="events-filter-sort"
                        value={props.draft.sort}
                        onChange={(event) => patch({ sort: event.currentTarget.value as Sort })}
                    >
                        <For each={SORTS}>{(option) => <option value={option.value}>{option.label}</option>}</For>
                    </Select>
                </div>
            </div>

            <div class="flex flex-wrap items-end gap-3">
                <div class={`${FIELD} min-w-[16rem] flex-1`}>
                    <label class={LABEL} for="events-filter-q">
                        Search
                    </label>
                    <Input
                        id="events-filter-q"
                        type="search"
                        autocomplete="off"
                        placeholder="plate, description, sub-label…"
                        value={props.draft.q}
                        onInput={(event) => patch({ q: event.currentTarget.value })}
                    />
                </div>

                <Button
                    variant="secondary"
                    size="sm"
                    disabled={isDraftEmpty(props.draft)}
                    onClick={props.onReset}
                >
                    Reset filters
                </Button>
            </div>
        </form>

            <Dialog
                open={editor() !== null}
                title={editor() === 'rename' ? 'Rename saved view' : 'Save current view'}
                description={
                    editor() === 'rename'
                        ? 'Only the name changes; the saved filters stay the same.'
                        : 'The current URL filters are saved under this name.'
                }
                onClose={closeEditor}
            >
                <form class="space-y-3" onSubmit={submit}>
                    <div class={FIELD}>
                        <label class={LABEL} for="events-saved-view-name">
                            Name
                        </label>
                        <Input
                            id="events-saved-view-name"
                            type="text"
                            autocomplete="off"
                            maxlength={80}
                            autofocus
                            value={name()}
                            invalid={notice() !== null}
                            onInput={(event) => {
                                setName(event.currentTarget.value);
                                setReplaceTarget(null);
                                setNotice(null);
                            }}
                        />
                    </div>

                    <Show when={notice()}>
                        {(message) => (
                            <p class="text-xs text-danger" role="alert">
                                {message()}
                            </p>
                        )}
                    </Show>

                    <div class="flex justify-end gap-2">
                        <Button variant="secondary" size="sm" onClick={closeEditor}>
                            Cancel
                        </Button>
                        <Button type="submit" size="sm" disabled={busy()}>
                            {replaceTarget()
                                ? 'Replace'
                                : editor() === 'rename'
                                  ? 'Rename'
                                  : 'Save'}
                        </Button>
                    </div>
                </form>
            </Dialog>

            <Dialog
                open={pendingDelete() !== null}
                title="Delete saved view"
                description="Only the saved filters are removed. The events they point at are not touched."
                onClose={() => {
                    setPendingDelete(null);
                    setNotice(null);
                }}
            >
                <p class="text-sm text-fg">
                    Delete “{pendingDelete()?.name}”?
                </p>

                <Show when={notice()}>
                    {(message) => (
                        <p class="mt-2 text-xs text-danger" role="alert">
                            {message()}
                        </p>
                    )}
                </Show>

                <div class="mt-4 flex justify-end gap-2">
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                            setPendingDelete(null);
                            setNotice(null);
                        }}
                    >
                        Cancel
                    </Button>
                    <Button variant="danger" size="sm" disabled={busy()} onClick={confirmDelete}>
                        Delete
                    </Button>
                </div>
            </Dialog>
        </>
    );
}
