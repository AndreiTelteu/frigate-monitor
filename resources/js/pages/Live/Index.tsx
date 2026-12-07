import ComingSoon from '../../components/ComingSoon';
import AppLayout from '../../layouts/AppLayout';

export default function Index() {
    return (
        <AppLayout>
            <ComingSoon
                pbi="PBI 020"
                title="Live"
                description="A grid of live camera tiles with MSE playback, a single audio lane and per-tile error recovery. It depends on the go2rtc wiring from PBI 020 and the lifecycle work in PBI 021."
            />
        </AppLayout>
    );
}
