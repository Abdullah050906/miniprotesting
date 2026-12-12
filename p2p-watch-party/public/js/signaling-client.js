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
        this.socket = new WebSocket(this.url);
        this.socket.onopen = () => {
            this.reconnectAttempts = 0;
            this.handlers.onOpen?.();
        };
        this.socket.onclose = () => {
            if (this.stopped) return;
            if (this.reconnectAttempts >= 5) return this.handlers.onClose?.(0);
            const backoffMs = Math.min(4000, 400 * 2 ** this.reconnectAttempts) + Math.random() * 200;
            this.reconnectAttempts++;
            this.handlers.onClose?.(backoffMs);
            this.reconnectTimer = setTimeout(() => this.connect(), backoffMs);
        };
        this.socket.onmessage = event => {
            let message;
            try {
                message = JSON.parse(event.data);
            } catch (error) {
                return;
            }
            this.handlers.onMessage?.(message);
        };
        return this.socket;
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
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.socket?.close();
    }
}
