export class SignalingClient {
    constructor(url, handlers = {}) {
        this.url = url;
        this.handlers = handlers;
        this.socket = null;
        this.reconnectAttempts = 0;
        this.messageNumber = 0;
        this.reconnectTimer = null;
    }

    get readyState() {
        return this.socket ? this.socket.readyState : WebSocket.CLOSED;
    }

    connect() {
        if (this.stopped || this.socket) return this.socket;
        clearTimeout(this.reconnectTimer);
        const ws = this.socket = new WebSocket(this.url);
        this.confirmedAt = null;
        const disconnected = event => {
            if (this.socket !== ws) return;
            this.socket = null;
            clearTimeout(this.deadline);
            if (ws.readyState < WebSocket.CLOSING) ws.close();
            // A replacement tab consumed our proof. Never race it for the seat.
            if (event?.code === 1000 && event.reason === 'Membership resumed') {
                this.close();
                this.handlers.onReplaced?.();
                return;
            }
            // An upgrade alone says nothing about room availability. Repeated
            // short-lived opens must not reset the retry budget.
            if (this.confirmedAt !== null && Date.now() - this.confirmedAt >= 5000)
                this.reconnectAttempts = 0;
            // Ten retries cover about 30 seconds even on immediate refusal,
            // including outages longer than the server's 15-second resume lease.
            if (this.reconnectAttempts >= 10) return this.handlers.onClose?.(0);
            const backoffMs = Math.min(4000, 400 * 2 ** this.reconnectAttempts++) + Math.random() * 200;
            this.reconnectTimer = setTimeout(() => this.connect(), backoffMs);
            this.handlers.onClose?.(backoffMs);
        };
        this.expire = disconnected;
        this.expectReply(); // Opening TCP or receiving WELCOME can both stall.
        ws.onopen = () => {
            if (this.socket === ws) this.handlers.onOpen?.();
        };
        ws.onclose = disconnected;
        ws.onmessage = event => {
            if (this.socket !== ws) return;
            let message;
            try {
                message = JSON.parse(event.data);
            } catch {
                return;
            }
            if (!message || typeof message.type !== 'string') return;
            this.handlers.onMessage?.(message);
        };
        return ws;
    }

    expectReply() {
        clearTimeout(this.deadline);
        this.deadline = setTimeout(this.expire, 8000);
    }

    confirmed() {
        clearTimeout(this.deadline);
        this.confirmedAt ??= Date.now();
    }

    retry() {
        if (this.stopped || this.socket) return;
        this.reconnectAttempts = 0;
        this.connect();
    }

    send(message) {
        if (this.socket?.readyState === WebSocket.OPEN) {
            const data = typeof message === 'string' ? JSON.parse(message) : message;
            if (data.version === 1) {
                const { version, type, roomId, ...payload } = data;
                const envelope = { version, type, messageId: String(++this.messageNumber), roomId, payload };
                if (type === 'SIGNAL') {
                    const key = Object.keys(payload.payload)[0];
                    if (['offer', 'answer', 'ice'].includes(key)) {
                        envelope.type = 'SIGNAL_' + key.toUpperCase();
                        envelope.payload = { target: payload.target, [key]: payload.payload[key] };
                    }
                }
                this.socket.send(JSON.stringify(envelope));
            } else {
                this.socket.send(JSON.stringify(data));
            }
            return true;
        }
        return false;
    }

    close() {
        this.stopped = true;
        clearTimeout(this.reconnectTimer);
        clearTimeout(this.deadline);
        const ws = this.socket;
        this.socket = null;
        ws?.close();
    }
}
