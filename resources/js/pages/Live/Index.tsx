import AppLayout from '../../layouts/AppLayout';

import LiveGrid, { type LivePageProps } from './LiveGrid';

export default function Index(props: LivePageProps) {
    return (
        <AppLayout>
            <LiveGrid
                cameras={props.cameras}
                streams={props.streams}
                codecs={props.codecs}
                layout={props.layout}
                latencyMode={props.latencyMode}
                go2rtcStatus={props.go2rtcStatus}
            />
        </AppLayout>
    );
}
