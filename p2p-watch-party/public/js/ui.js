export function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

export function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 MB';
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function roomErrorMessage(code) {
    if (code === 'ROOM_FULL') return 'This room has reached 8 participants including the host.';
    if (code === 'INVALID_INVITE') return 'This link is missing a valid invite for this room. Ask the host to click Share Room and open the full copied link.';
    if (code === 'EXPIRED_INVITE') return 'This invite has expired. Ask the host to click Share Room for a fresh link.';
    return code.replaceAll('_', ' ');
}
