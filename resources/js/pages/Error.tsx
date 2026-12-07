interface Props {
    error: {
        status: number;
        message: string;
    };
}

export default function Error(props: Props) {
    return (
        <div class="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-slate-100">
            <main class="flex items-center gap-4 text-slate-400">
                <span class="border-r border-white/15 pr-4 text-lg font-medium text-white">
                    {props.error.status}
                </span>
                <p class="text-sm">{props.error.message}</p>
            </main>
        </div>
    );
}
