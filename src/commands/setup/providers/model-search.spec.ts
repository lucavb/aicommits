import { afterEach, describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { autocomplete as clackAutocomplete } from '@clack/prompts';
import { SetupHandler } from '../../../handlers/setup.handler';
import { type ClackPromptService } from '../../../services/clack-prompt.service';
import { type ModelSetupContext } from './types';
import { openaiHandler } from './openai';
import { anthropicHandler } from './anthropic';
import { bedrockHandler } from './bedrock';
import { ollamaHandler } from './ollama';
import { openrouterHandler } from './openrouter';

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }));
vi.mock('@aws-sdk/client-bedrock', () => ({
    BedrockClient: class {
        readonly send = sendMock;
    },
    ListFoundationModelsCommand: class {},
    ListInferenceProfilesCommand: class {},
}));

const context: ModelSetupContext = {
    profile: 'default',
    locateCredential: () => ({ required: false, candidates: [] }),
};

describe('searchable setup models', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('offers OpenAI models in a bounded searchable prompt with the current model selected', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({
                    object: 'list',
                    data: [
                        { id: 'gpt-first', object: 'model' },
                        { id: 'gpt-current', object: 'model' },
                    ],
                }),
            }),
        );
        const autocomplete = vi.fn().mockResolvedValue('gpt-current');
        const prompt = {
            text: vi.fn().mockResolvedValueOnce('https://api.openai.com/v1').mockResolvedValueOnce('test-key'),
            select: vi.fn().mockResolvedValue('gpt-current'),
            autocomplete,
            spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
            note: vi.fn(),
            confirm: vi.fn().mockResolvedValue(false),
            isCancel: () => false,
        } as unknown as ClackPromptService;

        const result = await openaiHandler.setup(prompt, context, { model: 'gpt-current' });

        expect(result.model).toBe('gpt-current');
        expect(result.apiKey).toBe('test-key');
        expect(autocomplete).toHaveBeenCalledWith(
            expect.objectContaining({
                options: [
                    { value: 'gpt-first', label: 'gpt-first' },
                    { value: 'gpt-current', label: 'gpt-current' },
                ],
                initialValue: 'gpt-current',
                maxItems: 8,
                validate: expect.any(Function),
            }),
        );
    });

    it.each([
        [
            'Anthropic',
            anthropicHandler,
            {
                data: [
                    { id: 'first', display_name: 'First' },
                    { id: 'current', display_name: 'Current' },
                ],
            },
        ],
        ['Bedrock', bedrockHandler, null],
        ['Ollama', ollamaHandler, { models: [{ name: 'first' }, { name: 'current' }] }],
        [
            'OpenRouter',
            openrouterHandler,
            {
                data: [
                    { id: 'first', name: 'First' },
                    { id: 'current', name: 'Current' },
                ],
            },
        ],
    ])('offers %s models in a bounded searchable prompt', async (_name, handler, payload) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => payload }));
        sendMock
            .mockReset()
            .mockResolvedValueOnce({
                modelSummaries: [
                    { modelId: 'first', modelName: 'First', outputModalities: ['TEXT'] },
                    { modelId: 'current', modelName: 'Current', outputModalities: ['TEXT'] },
                ],
            })
            .mockResolvedValueOnce({ inferenceProfileSummaries: [] });
        const autocomplete = vi.fn().mockResolvedValue('current');
        const prompt = {
            text: vi.fn().mockResolvedValueOnce('https://example.com').mockResolvedValueOnce('test-key'),
            select: vi.fn().mockResolvedValue('current'),
            autocomplete,
            spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
            note: vi.fn(),
        } as unknown as ClackPromptService;

        const result = await handler.setup(prompt, context, { model: 'current' });

        expect(result.model).toBe('current');
        expect(autocomplete).toHaveBeenCalledWith(
            expect.objectContaining({
                initialValue: 'current',
                maxItems: 8,
                validate: expect.any(Function),
                options: [expect.objectContaining({ value: 'first' }), expect.objectContaining({ value: 'current' })],
            }),
        );
    });
});

describe('setup model selection edge cases', () => {
    const cases = [
        {
            name: 'OpenAI',
            handler: openaiHandler,
            payload: { object: 'list', data: [{ id: 'first', object: 'model' }] },
            empty: { object: 'list', data: [] },
        },
        {
            name: 'Anthropic',
            handler: anthropicHandler,
            payload: { data: [{ id: 'first', display_name: 'First' }] },
            empty: { data: [] },
        },
        { name: 'Bedrock', handler: bedrockHandler, payload: null, empty: null },
        { name: 'Ollama', handler: ollamaHandler, payload: { models: [{ name: 'first' }] }, empty: { models: [] } },
        {
            name: 'OpenRouter',
            handler: openrouterHandler,
            payload: { data: [{ id: 'first', name: 'First' }] },
            empty: { data: [] },
        },
    ] as const;

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    function prepare(payload: unknown, isEmpty = false) {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => payload }));
        sendMock
            .mockReset()
            .mockResolvedValueOnce({
                modelSummaries: isEmpty ? [] : [{ modelId: 'first', modelName: 'First', outputModalities: ['TEXT'] }],
            })
            .mockResolvedValueOnce({ inferenceProfileSummaries: [] });
        const autocomplete = vi.fn().mockResolvedValue('first');
        const stop = vi.fn();
        const prompt = {
            text: vi.fn().mockResolvedValueOnce('https://example.com').mockResolvedValueOnce('test-key'),
            autocomplete,
            select: vi.fn(),
            spinner: () => ({ start: vi.fn(), stop }),
            note: vi.fn(),
            confirm: vi.fn().mockResolvedValue(false),
            isCancel: () => false,
        } as unknown as ClackPromptService;
        return { prompt, autocomplete, stop };
    }

    it.each(cases)(
        '$name falls back to the first model when the saved one is missing',
        async ({ handler, payload }) => {
            const { prompt, autocomplete } = prepare(payload);
            expect((await handler.setup(prompt, context, { model: 'missing' })).model).toBe('first');
            expect(autocomplete).toHaveBeenCalledWith(expect.objectContaining({ initialValue: 'first' }));
        },
    );

    it.each(cases)(
        '$name returns a cancelled model without proceeding when autocomplete is cancelled',
        async ({ handler, payload }) => {
            const { prompt, autocomplete } = prepare(payload);
            autocomplete.mockResolvedValue(Symbol('cancel'));
            expect((await handler.setup(prompt, context)).model).toBeNull();
            expect(prompt.confirm).not.toHaveBeenCalled();
        },
    );

    it.each(cases)('$name does not prompt when fetching returns no models', async ({ handler, empty }) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { prompt, autocomplete, stop } = prepare(empty, true);
        expect((await handler.setup(prompt, context)).model).toBeNull();
        expect(autocomplete).not.toHaveBeenCalled();
        expect(stop).toHaveBeenCalledWith(expect.stringMatching(/No .*models found|Failed to fetch models/i));
    });

    it.each(cases)('$name does not prompt after a fetch failure', async ({ handler, payload }) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { prompt, autocomplete, stop } = prepare(payload);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        sendMock.mockReset().mockRejectedValue(new Error('offline'));
        expect((await handler.setup(prompt, context)).model).toBeNull();
        expect(autocomplete).not.toHaveBeenCalled();
        expect(stop).toHaveBeenCalledWith(expect.stringContaining('Failed to fetch models'));
    });

    it.each(cases)('$name saves the selected model through setup', async ({ name, payload }) => {
        const { prompt } = prepare(payload);
        vi.mocked(prompt.select).mockResolvedValueOnce(name.toLowerCase()).mockResolvedValueOnce('simple');
        vi.mocked(prompt.text).mockImplementation(async ({ message }) => {
            if (message.includes('base URL')) {
                return 'https://example.com';
            }
            if (message.includes('API key')) {
                return 'test-key';
            }
            return 'en';
        });
        Object.assign(prompt, { intro: vi.fn(), outro: vi.fn() });
        const store = {
            filePath: '/test/config.yaml',
            getProfileNames: () => [],
            getRawProfile: () => undefined,
            updateProfile: vi.fn(),
            save: vi.fn().mockResolvedValue(undefined),
        };
        const handler = new SetupHandler(
            store as unknown as ConstructorParameters<typeof SetupHandler>[0],
            { name: 'default' } as ConstructorParameters<typeof SetupHandler>[1],
            {} as ConstructorParameters<typeof SetupHandler>[2],
            prompt,
        );
        await handler.run();
        expect(store.updateProfile).toHaveBeenCalledWith('default', expect.objectContaining({ model: 'first' }));
        if (['OpenAI', 'Anthropic', 'OpenRouter'].includes(name)) {
            expect(store.updateProfile).toHaveBeenCalledWith(
                'default',
                expect.objectContaining({ apiKey: 'test-key' }),
            );
        }
        expect(store.save).toHaveBeenCalledOnce();
    });
});

it('keeps the real autocomplete open when Enter is pressed with no matches', async () => {
    vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ models: [{ name: 'first' }] }),
        }),
    );
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    const output = Object.assign(new PassThrough(), { columns: 100, rows: 50 });
    let rendered = '';
    output.on('data', (chunk: Buffer) => {
        rendered += chunk.toString();
    });
    const prompt = {
        text: vi.fn().mockResolvedValue('https://example.com'),
        spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
        autocomplete: (options: Parameters<ClackPromptService['autocomplete']>[0]) =>
            clackAutocomplete({ ...options, input, output }),
    } as unknown as ClackPromptService;
    let settled = false;
    const result = ollamaHandler.setup(prompt, context).then((value) => {
        settled = true;
        return value;
    });
    try {
        await new Promise((resolve) => setTimeout(resolve, 30));
        input.write('not-a-model');
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(rendered).toContain('No matches found');
        input.write('\r');
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(settled).toBe(false);
    } finally {
        input.write('\u0003');
        await result;
        input.destroy();
        output.destroy();
        vi.unstubAllGlobals();
    }
});

it.each([
    ['label', 'Azure Wolf'],
    ['ID', 'vendor/beta-002'],
])('selects an Anthropic model by searching its %s in real Clack', async (_kind, query) => {
    vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                data: [
                    { id: 'vendor/alpha-001', display_name: 'Crimson Falcon' },
                    { id: 'vendor/beta-002', display_name: 'Azure Wolf' },
                ],
            }),
        }),
    );
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    const output = Object.assign(new PassThrough(), { columns: 100, rows: 50 });
    output.resume();
    const prompt = {
        text: vi.fn().mockResolvedValue('https://example.com'),
        spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
        autocomplete: (options: Parameters<ClackPromptService['autocomplete']>[0]) =>
            clackAutocomplete({ ...options, input, output }),
    } as unknown as ClackPromptService;
    const result = anthropicHandler.setup(prompt, context, { apiKey: 'test' });
    try {
        await new Promise((resolve) => setTimeout(resolve, 30));
        input.write(query);
        await new Promise((resolve) => setTimeout(resolve, 30));
        input.write('\r');
        expect((await result).model).toBe('vendor/beta-002');
    } finally {
        input.write('\u0003');
        input.destroy();
        output.destroy();
        vi.unstubAllGlobals();
    }
});
