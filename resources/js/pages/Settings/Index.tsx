import ComingSoon from '../../components/ComingSoon';
import AppLayout from '../../layouts/AppLayout';

export default function Index() {
    return (
        <AppLayout>
            <ComingSoon
                pbi="PBI 025"
                title="Settings"
                description="Playback, preview and camera preferences persisted in localStorage, plus the health and version banners from PBI 024."
            />
        </AppLayout>
    );
}
