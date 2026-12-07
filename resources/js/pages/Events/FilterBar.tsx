import { router } from 'inertia-adapter-solid';
import { createSignal, For, Show } from 'solid-js';

import Button from '../../components/ui/Button';
import Dialog from '../../components/ui/Dialog';
import Input from '../../components/ui/Input';
import Select from '../../components/ui/Select';
import type { CameraOption, LabelCount, Sort } from '../../lib/events';
import { t, type MessageKey } from '../../i18n';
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

const SORTS: Array<{ value: Sort; label: MessageKey }> = [
    { value: 'date_desc', label: 'filter.sort.date_desc' },
    { value: 'date_asc', label: 'filter.sort.date_asc' },
    { value: 'score_desc', label: 'filter.sort.score_desc' },
    { value: 'score_asc', label: 'filter.sort.score_asc' },
];

function countFor(counts: LabelCount[], label: string): number | undefined {
    return counts.find((entry) => entry.label === label)?.count;
}

export default function FilterBar(props: FilterBarProps) {
    const patch = (values: Partial<FilterDraft>) => props.onChange({ ...props.draft, ...values });

    const [views, setViews] = createSignal<SavedView[]>([...(props.savedViews ?? [])]);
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
            setNotice(t('filter.editor.nameRequired'));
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
                    setNotice(t('filter.editor.exists', { name: value }));
                    return;
                }

                const saved = await updateView(view.id, { name: value }, props.csrfToken);

                setViews(upsertView(views(), saved));
                setSelected(String(saved.id));
            } else {
                const existing = findView(views(), value);

                if (existing && replaceTarget()?.id !== existing.id) {
                    setReplaceTarget(existing);
                    setNotice(t('filter.editor.replaceQuestion', { name: existing.name }));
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
                aria-label={t('filter.form')}
                class="space-y-4 rounded-panel border border-line bg-surface/60 p-4"
                onSubmit={(event) => event.preventDefault()}
            >
                <div class="flex flex-wrap items-end gap-3">
                    <div class={`${FIELD} min-w-[14rem] flex-1`}>
                        <label class={LABEL} for="events-saved-view">
                            {t('filter.savedView')}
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
                            <option value="">{t('filter.applySavedView')}</option>
                            <For each={views()}>
                                {(view) => <option value={String(view.id)}>{view.name}</option>}
                            </For>
                        </Select>
                    </div>

                    <Button variant="secondary" size="sm" onClick={() => openEditor('save')}>
                        {t('filter.saveCurrentView')}
                    </Button>

                    <Show when={selectedView()}>
                        {(view) => (
                            <>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => openEditor('rename')}
                                >
                                    {t('filter.rename')}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                        setNotice(null);
                                        setPendingDelete(view());
                                    }}
                                >
                                    {t('filter.delete')}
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
                    <legend class={LABEL}>{t('filter.camera')}</legend>
                    <div class="flex flex-wrap gap-1.5">
                        <Show
                            when={props.cameras.length > 0}
                            fallback={<p class="text-xs text-fg-subtle">{t('filter.noCameras')}</p>}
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
                        {t('filter.label')}
                    </label>
                    <Select
                        id="events-filter-label"
                        value={props.draft.labels}
                        onChange={(event) => patch({ labels: event.currentTarget.value })}
                    >
                        <option value="">{t('filter.anyLabel')}</option>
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
                        {t('filter.subLabel')}
                    </label>
                    <Input
                        id="events-filter-sub-label"
                        type="text"
                        autocomplete="off"
                        placeholder={t('filter.subLabelHint')}
                        value={props.draft.subLabels}
                        onChange={(event) => patch({ subLabels: event.currentTarget.value })}
                    />
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-zone">
                        {t('filter.zone')}
                    </label>
                    <Input
                        id="events-filter-zone"
                        type="text"
                        autocomplete="off"
                        placeholder={t('filter.zoneHint')}
                        value={props.draft.zones}
                        onChange={(event) => patch({ zones: event.currentTarget.value })}
                    />
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-after">
                        {t('filter.from')}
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
                        {t('filter.to')}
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
                        {t('filter.minScore')}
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
                        {t('filter.maxScore')}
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
                        {t('filter.clip')}
                    </label>
                    <Select
                        id="events-filter-has-clip"
                        value={props.draft.hasClip}
                        onChange={(event) =>
                            patch({ hasClip: event.currentTarget.value as FilterDraft['hasClip'] })
                        }
                    >
                        <option value="">{t('filter.any')}</option>
                        <option value="true">{t('filter.hasClip')}</option>
                        <option value="false">{t('filter.snapshotOnly')}</option>
                    </Select>
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-in-progress">
                        {t('filter.state')}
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
                        <option value="">{t('filter.any')}</option>
                        <option value="true">{t('filter.inProgress')}</option>
                        <option value="false">{t('filter.finished')}</option>
                    </Select>
                </div>

                <div class={FIELD}>
                    <label class={LABEL} for="events-filter-sort">
                        {t('filter.sort')}
                    </label>
                    <Select
                        id="events-filter-sort"
                        value={props.draft.sort}
                        onChange={(event) => patch({ sort: event.currentTarget.value as Sort })}
                    >
                        <For each={SORTS}>{(option) => <option value={option.value}>{t(option.label)}</option>}</For>
                    </Select>
                </div>
            </div>

            <div class="flex flex-wrap items-end gap-3">
                <div class={`${FIELD} min-w-[16rem] flex-1`}>
                    <label class={LABEL} for="events-filter-q">
                        {t('filter.search')}
                    </label>
                    <Input
                        id="events-filter-q"
                        type="search"
                        autocomplete="off"
                        placeholder={t('filter.searchHint')}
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
                    {t('events.resetFilters')}
                </Button>
            </div>
        </form>

            <Dialog
                open={editor() !== null}
                title={editor() === 'rename' ? t('filter.editor.renameTitle') : t('filter.editor.saveTitle')}
                description={
                    editor() === 'rename'
                        ? t('filter.editor.renameDescription')
                        : t('filter.editor.saveDescription')
                }
                onClose={closeEditor}
            >
                <form class="space-y-3" onSubmit={submit}>
                    <div class={FIELD}>
                        <label class={LABEL} for="events-saved-view-name">
                            {t('filter.editor.name')}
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
                            {t('common.cancel')}
                        </Button>
                        <Button type="submit" size="sm" disabled={busy()}>
                            {replaceTarget()
                                ? t('common.replace')
                                : editor() === 'rename'
                                  ? t('common.rename')
                                  : t('common.save')}
                        </Button>
                    </div>
                </form>
            </Dialog>

            <Dialog
                open={pendingDelete() !== null}
                title={t('filter.deleteView.title')}
                description={t('filter.deleteView.description')}
                onClose={() => {
                    setPendingDelete(null);
                    setNotice(null);
                }}
            >
                <p class="text-sm text-fg">
                    {t('filter.deleteView.question', { name: pendingDelete()?.name ?? '' })}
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
                        {t('common.cancel')}
                    </Button>
                    <Button variant="danger" size="sm" disabled={busy()} onClick={confirmDelete}>
                        {t('common.delete')}
                    </Button>
                </div>
            </Dialog>
        </>
    );
}
