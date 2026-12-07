/** Joins conditional class names. Kept tiny on purpose: no class-name library. */
export function cx(...parts: Array<string | false | null | undefined>): string {
    return parts.filter(Boolean).join(' ');
}
