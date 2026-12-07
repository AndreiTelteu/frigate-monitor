import AppLayout from '../../layouts/AppLayout';

import TimelineView, { type TimelinePageProps } from './TimelineView';

export default function Index(props: TimelinePageProps) {
    return (
        <AppLayout>
            <TimelineView
                camera={props.camera}
                day={props.day}
                coverage={props.coverage}
                markers={props.markers}
                recordingsSummary={props.recordingsSummary}
                cameras={props.cameras}
                selectedEvent={props.selectedEvent}
                error={props.error}
            />
        </AppLayout>
    );
}
