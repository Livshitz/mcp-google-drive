import type { IRequest } from 'itty-router';
import type { RouterWrapper } from 'edge.libx.js';
import type { Config } from '../config.ts';
import type { DocsClient } from '../docs/client.ts';
import type { FileCache } from './file-cache.ts';
import { required } from './utils.ts';

export function registerDocsRoutes(rw: RouterWrapper, client: DocsClient, fileCache: FileCache, cfg: Config) {
    const guardWrite = () => {
        if (cfg.readOnly) throw Object.assign(new Error('Write operations disabled (MCP_READONLY=true)'), { status: 403 });
    };

    rw.router.post('/doc/create', async (req: IRequest) => {
        guardWrite();
        const body = await req.json();
        const data = await client.createFromHtml({ title: required(body.title, 'title'), html: required(body.html, 'html'), folderId: body.folderId });
        return fileCache.write('doc_create', data.documentId, data);
    });

    rw.router.post('/doc/comment', async (req: IRequest) => {
        guardWrite();
        const body = await req.json();
        const documentId = required(body.documentId, 'documentId');
        // Some MCP clients send an array param as a JSON string.
        const raw = typeof body.comments === 'string' ? JSON.parse(body.comments) : body.comments;
        const comments = raw || (body.content ? [body] : undefined);
        const data = await client.insertComments({ documentId, comments });
        return fileCache.write('doc_comment', documentId, data);
    });

    rw.describeMCP('/doc/create', 'POST', {
        description: 'Create a formatted Google Doc from HTML (Drive import: h1-h6 become headings, ul/ol lists, b/i/a/table kept). Returns documentId + url. Owner = the calling identity (share it afterwards).',
        params: {
            title: { description: 'Doc title.' },
            html: { description: 'Full HTML (<html><body>…). Escape & and < in text.' },
            folderId: { description: 'Optional parent folder id.' },
        },
    });

    rw.describeMCP('/doc/comment', 'POST', {
        description: 'Pin comments to text in a Google Doc (Docs API insertComment; shows on the highlighted text like a human comment). Use this, not post_drive_comments, for Docs (those land as "Original content deleted"). Body: { documentId, comments:[{ content, quote | startIndex+endIndex, occurrence?, assigneeEmailAddress? }] } or a single { documentId, content, quote }. One atomic batch; fails loudly if a quote is missing or Google does not report commentUpdateState=ALL_SAVED. Result lists each commentId + the exact quoted text.',
        params: {
            documentId: { description: 'Google Doc id.' },
            comments: { type: 'array', description: 'Array of { content, quote (exact doc text to highlight) or startIndex+endIndex, occurrence (1-based, when quote repeats), assigneeEmailAddress? }.' },
            content: { description: 'Single-comment shorthand: comment text.' },
            quote: { description: 'Single-comment shorthand: exact text to pin to.' },
        },
    });
}
