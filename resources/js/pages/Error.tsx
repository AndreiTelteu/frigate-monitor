interface Props {
    error: {
        status: number;
        message: string;
    };
}

export default function Error(props: Props) {
    return (
        <div class="flex min-h-screen items-center justify-center bg-canvas px-6 text-fg">
            <main class="flex items-center gap-4 text-fg-muted">
                <span class="border-r border-line-strong pr-4 text-lg font-medium text-fg">
                    {props.error.status}
                </span>
                <p class="text-sm">{props.error.message}</p>
            </main>
        </div>
    );
}
