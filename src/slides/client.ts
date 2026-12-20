import type {
    AddSlideOptions,
    ApplyMasterOptions,
    CreatePresentationOptions,
    DeleteSlideOptions,
    DimensionUnit,
    DuplicateSlideOptions,
    FormatTextOptions,
    GetMastersOptions,
    GetPresentationOptions,
    GetSlidesContentOptions,
    GetSlideThumbnailOptions,
    InsertImageOptions,
    InsertTextBoxOptions,
    Position,
    SetBackgroundOptions,
    SetPageSizeOptions,
    SetSlideTextOptions,
    SetSpeakerNotesOptions,
    Size,
    TextStyle,
} from './types.ts';

const SLIDES_BASE = 'https://slides.googleapis.com/v1/presentations';

export class SlidesClient {
    constructor(private readonly getAccessToken: () => Promise<string>) {}

    async createPresentation(options: CreatePresentationOptions) {
        const data = await this.request(SLIDES_BASE, {
            method: 'POST',
            body: { title: options.title },
        });
        return {
            presentationId: data.presentationId,
            title: data.title,
            url: `https://docs.google.com/presentation/d/${data.presentationId}/edit`,
            slidesCount: data.slides?.length ?? 0,
        };
    }

    async getPresentation(options: GetPresentationOptions) {
        const data = await this.request(`${SLIDES_BASE}/${enc(options.presentationId)}`);
        return {
            presentationId: data.presentationId,
            title: data.title,
            url: `https://docs.google.com/presentation/d/${data.presentationId}/edit`,
            slidesCount: data.slides?.length ?? 0,
            slides: (data.slides || []).map((s: any) => ({
                objectId: s.objectId,
                layoutId: s.slideProperties?.layoutObjectId,
            })),
        };
    }

    async getSlidesContent(options: GetSlidesContentOptions) {
        const data = await this.request(`${SLIDES_BASE}/${enc(options.presentationId)}`);
        const allSlides: any[] = data.slides || [];
        if (options.slideIndex != null) {
            if (options.slideIndex < 0 || options.slideIndex >= allSlides.length) {
                throw err(`slideIndex ${options.slideIndex} out of range (0-${allSlides.length - 1})`, 400);
            }
        }
        const selected = options.slideIndex != null ? [allSlides[options.slideIndex]] : allSlides;
        return {
            presentationId: data.presentationId,
            title: data.title,
            url: `https://docs.google.com/presentation/d/${data.presentationId}/edit`,
            slidesCount: allSlides.length,
            slides: selected.map((slide: any, i: number) => ({
                index: options.slideIndex ?? i,
                objectId: slide.objectId,
                elements: extractElements(slide.pageElements || []),
            })),
        };
    }

    async getSlideThumbnails(options: GetSlideThumbnailOptions) {
        const validSizes = new Set(['SMALL', 'MEDIUM', 'LARGE']);
        const size = options.size || 'LARGE';
        if (!validSizes.has(size)) throw err(`Invalid size "${size}". Use SMALL, MEDIUM, or LARGE.`, 400);
        const qs = `?thumbnailProperties.thumbnailSize=${size}&thumbnailProperties.mimeType=PNG`;

        if (options.pageObjectId) {
            const thumb = await this.request(
                `${SLIDES_BASE}/${enc(options.presentationId)}/pages/${enc(options.pageObjectId)}/thumbnail${qs}`,
            );
            return {
                presentationId: options.presentationId,
                thumbnails: [{ pageObjectId: options.pageObjectId, ...thumb }],
            };
        }

        const data = await this.request(`${SLIDES_BASE}/${enc(options.presentationId)}`);
        const allSlides: any[] = data.slides || [];

        if (options.slideIndex != null) {
            if (options.slideIndex < 0 || options.slideIndex >= allSlides.length) {
                throw err(`slideIndex ${options.slideIndex} out of range (0-${allSlides.length - 1})`, 400);
            }
            const slide = allSlides[options.slideIndex];
            const thumb = await this.request(
                `${SLIDES_BASE}/${enc(options.presentationId)}/pages/${enc(slide.objectId)}/thumbnail${qs}`,
            );
            return {
                presentationId: options.presentationId,
                thumbnails: [{ pageObjectId: slide.objectId, index: options.slideIndex, ...thumb }],
            };
        }

        const thumbnails = await Promise.all(
            allSlides.map(async (slide: any, i: number) => {
                const thumb = await this.request(
                    `${SLIDES_BASE}/${enc(options.presentationId)}/pages/${enc(slide.objectId)}/thumbnail${qs}`,
                );
                return { pageObjectId: slide.objectId, index: i, ...thumb };
            }),
        );
        return { presentationId: options.presentationId, thumbnails };
    }

    async addSlide(options: AddSlideOptions) {
        const objectId = genId();
        const request: any = {
            createSlide: {
                objectId,
                ...(options.insertionIndex != null && { insertionIndex: options.insertionIndex }),
                ...(options.layout && {
                    slideLayoutReference: { predefinedLayout: options.layout },
                }),
            },
        };
        await this.batchUpdate(options.presentationId, [request]);
        return { slideId: objectId };
    }

    async setSlideText(options: SetSlideTextOptions) {
        const pres = await this.request(`${SLIDES_BASE}/${enc(options.presentationId)}`);
        const slide = pres.slides?.find((s: any) => s.objectId === options.slideId);
        if (!slide) throw err(`Slide ${options.slideId} not found`, 404);

        const element = findPlaceholder(slide, options.placeholder);
        if (!element) throw err(`Placeholder ${options.placeholder} not found on slide ${options.slideId}`, 404);

        const requests: any[] = [];
        if (hasText(element)) {
            requests.push({ deleteText: { objectId: element.objectId, textRange: { type: 'ALL' } } });
        }
        requests.push({ insertText: { objectId: element.objectId, text: options.text, insertionIndex: 0 } });
        await this.batchUpdate(options.presentationId, requests);
        return { objectId: element.objectId, placeholder: options.placeholder };
    }

    async insertTextBox(options: InsertTextBoxOptions) {
        const objectId = genId();
        const unit = options.position.unit || options.size.unit || 'PT';
        const requests: any[] = [
            {
                createShape: {
                    objectId,
                    shapeType: 'TEXT_BOX',
                    elementProperties: buildElementProperties(options.slideId, options.position, options.size, unit),
                },
            },
            { insertText: { objectId, text: options.text, insertionIndex: 0 } },
        ];
        await this.batchUpdate(options.presentationId, requests);
        return { objectId };
    }

    async insertImage(options: InsertImageOptions) {
        const objectId = genId();
        const unit = options.position.unit || options.size.unit || 'PT';
        const requests: any[] = [
            {
                createImage: {
                    objectId,
                    url: options.imageUrl,
                    elementProperties: buildElementProperties(options.slideId, options.position, options.size, unit),
                },
            },
        ];
        await this.batchUpdate(options.presentationId, requests);
        return { objectId };
    }

    async setBackground(options: SetBackgroundOptions) {
        const requests: any[] = [
            {
                updatePageProperties: {
                    objectId: options.slideId,
                    pageProperties: {
                        pageBackgroundFill: {
                            solidFill: {
                                color: { rgbColor: options.color },
                            },
                        },
                    },
                    fields: 'pageBackgroundFill.solidFill.color',
                },
            },
        ];
        await this.batchUpdate(options.presentationId, requests);
        return { slideId: options.slideId };
    }

    async setSpeakerNotes(options: SetSpeakerNotesOptions) {
        const pres = await this.request(`${SLIDES_BASE}/${enc(options.presentationId)}`);
        const slide = pres.slides?.find((s: any) => s.objectId === options.slideId);
        if (!slide) throw err(`Slide ${options.slideId} not found`, 404);

        const notesPage = slide.slideProperties?.notesPage;
        const notesShape = notesPage?.pageElements?.find(
            (el: any) => el.shape?.placeholder?.type === 'BODY',
        );
        if (!notesShape) throw err('Speaker notes placeholder not found', 404);

        const requests: any[] = [];
        if (hasText(notesShape)) {
            requests.push({ deleteText: { objectId: notesShape.objectId, textRange: { type: 'ALL' } } });
        }
        requests.push({ insertText: { objectId: notesShape.objectId, text: options.notes, insertionIndex: 0 } });
        await this.batchUpdate(options.presentationId, requests);
        return { objectId: notesShape.objectId };
    }

    async formatText(options: FormatTextOptions) {
        const hasIndex = options.startIndex != null || options.endIndex != null;
        const hasMatch = options.match != null;
        if (hasIndex && hasMatch) throw err('Cannot use both match and startIndex/endIndex', 400);
        if (hasMatch && !options.match) throw err('match must be a non-empty string', 400);

        let ranges: Array<{ startIndex: number; endIndex: number }>;

        if (hasMatch) {
            const fullText = await this.getElementText(options.presentationId, options.objectId);
            if (fullText == null) throw err(`Element ${options.objectId} has no text content`, 404);
            ranges = findMatchRanges(fullText, options.match!, options.matchAll ?? false);
            if (ranges.length === 0) {
                throw err(`Match "${options.match}" not found in element text. Actual: "${fullText.slice(0, 200)}"`, 404);
            }
        } else if (hasIndex) {
            ranges = [{ startIndex: options.startIndex ?? 0, endIndex: options.endIndex! }];
        } else {
            const style = buildTextStyle(options.style);
            const fields = buildTextStyleFields(options.style);
            await this.batchUpdate(options.presentationId, [{
                updateTextStyle: { objectId: options.objectId, textRange: { type: 'ALL' }, style, fields },
            }]);
            return { objectId: options.objectId, fields };
        }

        const style = buildTextStyle(options.style);
        const fields = buildTextStyleFields(options.style);
        const requests = ranges.map(range => ({
            updateTextStyle: {
                objectId: options.objectId,
                textRange: { type: 'FIXED_RANGE', startIndex: range.startIndex, endIndex: range.endIndex },
                style,
                fields,
            },
        }));
        await this.batchUpdate(options.presentationId, requests);
        return { objectId: options.objectId, fields, ...(hasMatch && { matchedRanges: ranges }) };
    }

    async getMasters(options: GetMastersOptions) {
        const data = await this.request(`${SLIDES_BASE}/${enc(options.presentationId)}`);
        const masters = (data.masters || []).map((m: any) => ({
            objectId: m.objectId,
            layouts: (m.layouts || []).map((l: any) => ({
                objectId: l.objectId,
                name: l.layoutProperties?.displayName || l.layoutProperties?.name,
            })),
        }));
        const layouts = (data.layouts || []).map((l: any) => ({
            objectId: l.objectId,
            name: l.layoutProperties?.displayName || l.layoutProperties?.name,
            masterObjectId: l.layoutProperties?.masterObjectId,
        }));
        return { masters, layouts };
    }

    async applyMaster(options: ApplyMasterOptions) {
        const requests: any[] = [
            {
                updateSlideProperties: {
                    objectId: options.slideId,
                    slideProperties: {
                        layoutObjectId: options.layoutId,
                    },
                    fields: 'layoutObjectId',
                },
            },
        ];
        await this.batchUpdate(options.presentationId, requests);
        return { slideId: options.slideId, layoutId: options.layoutId };
    }

    async duplicateSlide(options: DuplicateSlideOptions) {
        const objectId = genId();
        const requests: any[] = [
            {
                duplicateObject: {
                    objectId: options.slideId,
                    objectIds: { [options.slideId]: objectId },
                },
            },
        ];
        if (options.insertionIndex != null) {
            requests.push({
                updateSlidesPosition: {
                    slideObjectIds: [objectId],
                    insertionIndex: options.insertionIndex,
                },
            });
        }
        await this.batchUpdate(options.presentationId, requests);
        return { slideId: objectId };
    }

    async deleteSlide(options: DeleteSlideOptions) {
        const requests: any[] = [{ deleteObject: { objectId: options.slideId } }];
        await this.batchUpdate(options.presentationId, requests);
        return { deleted: options.slideId };
    }

    private async getElementText(presentationId: string, objectId: string): Promise<string | null> {
        const data = await this.request(`${SLIDES_BASE}/${enc(presentationId)}`);
        for (const slide of data.slides || []) {
            for (const el of slide.pageElements || []) {
                if (el.objectId === objectId) return extractRawText(el);
            }
        }
        return null;
    }

    /** Raw presentations.batchUpdate: any Slides API request (tables, replaceAllText, createShape, updateTableCellProperties...). Atomic: all or nothing. */
    /** A comment pinned to a shape/image/table (Slides API insertComment); fails loudly unless ALL_SAVED. */
    async insertComment(options: { presentationId: string; objectId: string; content: string; assigneeEmailAddress?: string }) {
        const insertComment = { content: options.content, objectId: options.objectId, ...(options.assigneeEmailAddress && { assigneeEmailAddress: options.assigneeEmailAddress }) };
        const data = await this.batchUpdate(options.presentationId, [{ insertComment }]);
        if (data?.commentUpdateState !== 'ALL_SAVED') throw Object.assign(new Error(`insertComment not saved: commentUpdateState=${data?.commentUpdateState}`), { details: data });
        return { commentId: data.replies?.[0]?.insertComment?.commentThread?.commentId, objectId: options.objectId, commentUpdateState: data.commentUpdateState };
    }

    async batchUpdate(presentationId: string, requests: any[]) {
        return await this.request(`${SLIDES_BASE}/${enc(presentationId)}:batchUpdate`, {
            method: 'POST',
            body: { requests },
        });
    }

    private async request(url: string, options: { method?: string; body?: any } = {}) {
        const token = await this.getAccessToken();
        const res = await fetch(url, {
            method: options.method || 'GET',
            headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/json',
            },
            body: options.body == null ? undefined : JSON.stringify(options.body),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
            const message = data?.error?.message || data?.error || `Google Slides API failed (${res.status})`;
            throw Object.assign(new Error(message), { status: res.status, details: data });
        }
        return data;
    }
}

function enc(id: string) {
    return encodeURIComponent(id);
}

function genId(): string {
    return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function err(message: string, status: number) {
    return Object.assign(new Error(message), { status });
}

function findPlaceholder(slide: any, type: string) {
    return slide.pageElements?.find(
        (el: any) => el.shape?.placeholder?.type === type,
    );
}

function hasText(element: any): boolean {
    const content = element?.shape?.text?.textElements;
    if (!Array.isArray(content)) return false;
    return content.some((te: any) => te.textRun?.content?.trim());
}

function extractRawText(element: any): string | null {
    const textElements = element?.shape?.text?.textElements;
    if (!Array.isArray(textElements)) return null;
    let text = '';
    for (const te of textElements) {
        if (te.textRun?.content) text += te.textRun.content;
    }
    return text || null;
}

function findMatchRanges(fullText: string, match: string, matchAll: boolean): Array<{ startIndex: number; endIndex: number }> {
    const ranges: Array<{ startIndex: number; endIndex: number }> = [];
    let from = 0;
    while (from <= fullText.length - match.length) {
        const idx = fullText.indexOf(match, from);
        if (idx === -1) break;
        ranges.push({ startIndex: idx, endIndex: idx + match.length });
        if (!matchAll) break;
        from = idx + match.length;
    }
    return ranges;
}

function buildTextStyle(style: TextStyle): any {
    const result: any = {};
    if (style.bold != null) result.bold = style.bold;
    if (style.italic != null) result.italic = style.italic;
    if (style.underline != null) result.underline = style.underline;
    if (style.fontSize != null) result.fontSize = { magnitude: style.fontSize, unit: 'PT' };
    if (style.fontFamily != null) result.fontFamily = style.fontFamily;
    if (style.foregroundColor) result.foregroundColor = { opaqueColor: { rgbColor: style.foregroundColor } };
    if (style.backgroundColor) result.backgroundColor = { opaqueColor: { rgbColor: style.backgroundColor } };
    if (style.link) result.link = { url: style.link };
    return result;
}

function buildTextStyleFields(style: TextStyle): string {
    const fields: string[] = [];
    if (style.bold != null) fields.push('bold');
    if (style.italic != null) fields.push('italic');
    if (style.underline != null) fields.push('underline');
    if (style.fontSize != null) fields.push('fontSize');
    if (style.fontFamily != null) fields.push('fontFamily');
    if (style.foregroundColor) fields.push('foregroundColor');
    if (style.backgroundColor) fields.push('backgroundColor');
    if (style.link) fields.push('link');
    return fields.join(',');
}

function classifyPlaceholder(shape: any): string {
    const type = shape?.placeholder?.type;
    if (type === 'TITLE' || type === 'CENTERED_TITLE') return 'TITLE';
    if (type === 'SUBTITLE') return 'SUBTITLE';
    if (type === 'BODY') return 'BODY';
    return 'TEXT_BOX';
}

function extractElements(pageElements: any[]): any[] {
    const results: any[] = [];
    for (const el of pageElements) {
        const textElements = el.shape?.text?.textElements;
        if (!Array.isArray(textElements)) continue;
        const textRuns: any[] = [];
        for (const te of textElements) {
            if (!te.textRun) continue;
            const content = te.textRun.content?.replace(/\n$/, '') ?? '';
            if (!content) continue;
            textRuns.push({
                text: content,
                bold: te.textRun.style?.bold ?? false,
                italic: te.textRun.style?.italic ?? false,
                strikethrough: te.textRun.style?.strikethrough ?? false,
                link: te.textRun.style?.link?.url ?? null,
            });
        }
        if (textRuns.length === 0) continue;
        results.push({
            objectId: el.objectId,
            type: classifyPlaceholder(el.shape),
            textRuns,
        });
    }
    return results;
}

function buildElementProperties(pageId: string, pos: Position, size: Size, unit: DimensionUnit) {
    return {
        pageObjectId: pageId,
        transform: {
            scaleX: 1,
            scaleY: 1,
            translateX: pos.x,
            translateY: pos.y,
            unit,
        },
        size: {
            width: { magnitude: size.width, unit },
            height: { magnitude: size.height, unit },
        },
    };
}
