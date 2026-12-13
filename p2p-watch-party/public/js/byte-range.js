// null means unsatisfiable or unsupported. Only single byte ranges are served.
export function byteRange(header, size) {
    if (!Number.isSafeInteger(size) || size <= 0) return null;
    if (header === null) return {start:0, end:size - 1, status:200};
    const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
    if (!match || (!match[1] && !match[2])) return null;
    const first = Number(match[1]), last = Number(match[2]);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
    if (!match[1] && !last) return null;
    const start = match[1] ? first : Math.max(0, size - last);
    const end = match[1] && match[2] ? Math.min(last, size - 1) : size - 1;
    return start <= end ? {start, end, status:206} : null;
}
