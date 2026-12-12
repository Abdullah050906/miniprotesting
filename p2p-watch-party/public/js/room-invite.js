export function createInviteDialog(dialog) {
    const field = dialog.querySelector('#inviteLink');
    const status = dialog.querySelector('#inviteStatus');
    const copy = dialog.querySelector('#copyInviteBtn');
    let timeout;

    function reset(message) {
        clearTimeout(timeout);
        field.value = '';
        copy.disabled = true;
        status.textContent = message;
    }

    async function copyLink() {
        const link = field.value;
        if (!link) return;
        field.select();
        try {
            await navigator.clipboard.writeText(link);
            if (field.value === link) status.textContent = 'Invite link copied.';
        } catch {
            if (field.value === link) status.textContent = 'Select the link above and copy it manually.';
        }
    }

    copy.onclick = copyLink;
    field.onclick = () => field.select();
    dialog.addEventListener('close', () => reset(''));

    return {
        open() {
            reset('Getting the room invite...');
            dialog.showModal();
            timeout = setTimeout(() => reset('The server has not replied. Close this dialog and try Share Room again.'), 8000);
        },
        receive({ roomId, inviteToken }) {
            if (!dialog.open) return;
            clearTimeout(timeout);
            const url = new URL(location.pathname, location.origin);
            url.searchParams.set('room', roomId);
            url.hash = new URLSearchParams({ invite: inviteToken });
            field.value = url.href;
            copy.disabled = false;
            status.textContent = 'Open this link in the guest browser.';
            void copyLink();
        },
        disconnected() {
            reset('Disconnected. Try Share Room again after the room reconnects.');
        }
    };
}
