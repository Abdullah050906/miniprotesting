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
    if (code === 'UNKNOWN_ROOM') return 'This room is closed or does not exist. Ask the host for a new Share Room link.';
    if (code === 'INVALID_RESUME') return 'Your session expired. Open a fresh Share Room link from the host.';
    if (code === 'SESSION_REPLACED') return 'Your session moved to another tab. Use that tab or join with a new invite.';
    if (code === 'INVALID_ROOM') return 'Enter a room name with letters, numbers, underscores or hyphens.';
    if (code === 'ROOM_FULL') return 'This room has reached 8 participants including the host.';
    if (code === 'INVALID_INVITE') return 'This link is missing a valid invite for this room. Ask the host to click Share Room and open the full copied link.';
    if (code === 'EXPIRED_INVITE') return 'This invite has expired. Ask the host to click Share Room for a fresh link.';
    return code.replaceAll('_', ' ');
}
