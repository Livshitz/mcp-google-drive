const DOCS_BASE = 'https://docs.googleapis.com/v1/documents';
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true';

export interface CreateDocOptions {
    title: string;
    /** HTML body; Drive converts it to a native Doc (h1-h6 → headings, ul/ol → lists, b/i/a/table kept). */
    html: string;
    folderId?: string;
}

export interface DocComment {
    content: string;
    /** Exact text to pin the comment to (first match unless `occurrence`). Alternative to startIndex/endIndex. */
    quote?: string;
    /** 1-based match number of `quote` when it repeats. Default 1. */
    occurrence?: number;
    startIndex?: number;
    endIndex?: number;
    assigneeEmailAddress?: string;
}

export interface InsertDocCommentsOptions {
    documentId: string;
    comments: DocComment[];
}

/** Text of the doc body with the Docs index of every char, so a quote maps to a range. */
export function indexDocText(doc: any): { text: string; at: number[] } {
    let text = '';
    const at: number[] = [];
    const walk = (content: any[] = []) => {
        for (const el of content) {
            for (const pe of el.paragraph?.elements || []) {
                const run: string = pe.textRun?.content ?? '';
                for (let i = 0; i < run.length; i++) at.push(pe.startIndex + i);
                text += run;
            }
            for (const row of el.table?.tableRows || []) for (const cell of row.tableCells || []) walk(cell.content);
            walk(el.tableOfContents?.content);
        }
    };
    walk(doc.body?.content);
    return { text, at };
}

/** A comment's range from its quote (or its explicit indices). Throws when the quote is not in the doc. */
export function resolveRange(index: { text: string; at: number[] }, c: DocComment): { startIndex: number; endIndex: number } {
    if (c.quote == null) {
        if (c.startIndex == null || c.endIndex == null) throw Object.assign(new Error('each comment needs quote or startIndex+endIndex'), { status: 400 });
        return { startIndex: c.startIndex, endIndex: c.endIndex };
    }
    let pos = -1;
    for (let n = 0; n < (c.occurrence ?? 1); n++) {
        pos = index.text.indexOf(c.quote, pos + 1);
        if (pos < 0) throw Object.assign(new Error(`quote not found${c.occurrence ? ` (occurrence ${c.occurrence})` : ''}: ${JSON.stringify(c.quote.slice(0, 80))}`), { status: 400 });
    }
    return { startIndex: index.at[pos], endIndex: index.at[pos + c.quote.length - 1] + 1 };
}

export class DocsClient {
    constructor(private readonly getAccessToken: () => Promise<string>) {}

    /** A native Google Doc from HTML (Drive import), so headings/lists/bold are real Doc formatting. */
    async createFromHtml(options: CreateDocOptions) {
        const boundary = `b${Date.now()}`;
        const meta = { name: options.title, mimeType: 'application/vnd.google-apps.document', ...(options.folderId && { parents: [options.folderId] }) };
        const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${options.html}\r\n--${boundary}--`;
        const file = await this.request(UPLOAD_URL, { method: 'POST', raw: body, contentType: `multipart/related; boundary=${boundary}` });
        return { documentId: file.id, title: file.name, url: file.webViewLink };
    }

    async getDocument(documentId: string) {
        return await this.request(`${DOCS_BASE}/${encodeURIComponent(documentId)}`);
    }

    /** Raw atomic documents.batchUpdate: any edit the helpers lack. */
    async batchUpdate(documentId: string, requests: any[]) {
        return await this.request(`${DOCS_BASE}/${encodeURIComponent(documentId)}:batchUpdate`, { method: 'POST', body: { requests } });
    }

    /** Comments pinned to text (Docs API insertComment), all in one atomic batch; fails loudly unless ALL_SAVED. */
    async insertComments(options: InsertDocCommentsOptions) {
        if (!options.comments?.length) throw Object.assign(new Error('comments is required'), { status: 400 });
        const index = indexDocText(await this.getDocument(options.documentId));
        const ranges = options.comments.map((c) => resolveRange(index, c));
        const requests = options.comments.map((c, i) => ({
            insertComment: { content: c.content, range: ranges[i], ...(c.assigneeEmailAddress && { assigneeEmailAddress: c.assigneeEmailAddress }) },
        }));
        const data = await this.batchUpdate(options.documentId, requests);
        // A comment save can fail while the batch still returns 200 (Google: commentUpdateState).
        if (data?.commentUpdateState !== 'ALL_SAVED') throw Object.assign(new Error(`insertComment not saved: commentUpdateState=${data?.commentUpdateState}`), { details: data });
        return {
            documentId: options.documentId,
            commentUpdateState: data.commentUpdateState,
            comments: (data.replies || []).map((r: any, i: number) => ({
                commentId: r.insertComment?.commentThread?.commentId,
                ...ranges[i],
                quoted: index.text.slice(index.at.indexOf(ranges[i].startIndex), index.at.indexOf(ranges[i].endIndex - 1) + 1),
            })),
        };
    }

    private async request(url: string, options: { method?: string; body?: any; raw?: string; contentType?: string } = {}) {
        const token = await this.getAccessToken();
        const res = await fetch(url, {
            method: options.method || 'GET',
            headers: { authorization: `Bearer ${token}`, 'content-type': options.contentType || 'application/json' },
            body: options.raw ?? (options.body == null ? undefined : JSON.stringify(options.body)),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
            const message = data?.error?.message || data?.error || `Google Docs API failed (${res.status})`;
            throw Object.assign(new Error(message), { status: res.status, details: data });
        }
        return data;
    }
}
