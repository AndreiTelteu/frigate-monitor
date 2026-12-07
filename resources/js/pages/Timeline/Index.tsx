import ComingSoon from '../../components/ComingSoon';
import AppLayout from '../../layouts/AppLayout';

export default function Index() {
    return (
        <AppLayout>
            <ComingSoon
                pbi="PBI 017"
                title="Timeline"
                description="A continuous per-camera timeline with event markers and exact seek. It depends on the coverage API and the merged-interval library from PBI 014."
            />
        </AppLayout>
    );
}
