import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod';
import project from '../package.json' with {type: 'json'};

const sessionId = z.string().uuid().describe('Synced session ID from list_sessions');
const eventId = z.string().min(1).max(200);
const kind = z.enum(['action', 'page', 'request', 'console', 'review', 'finding', 'note', 'attachment', 'capture-gap', 'session']);
const limit = z.number().int().min(1).max(50).default(20);
const cursor = z.string().max(100).optional().describe('Next cursor returned by the previous page');
const storageHint = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};

export function createReadOnlyMcp(queries) {
    return async function serveMcp(request, response, body) {
        const server = new McpServer({name: 'observatron', version: project.version});
        const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
        const add = (name, description, inputSchema, read) => server.registerTool(name,
            {description, inputSchema, annotations: storageHint}, async args => {
                try {
                    const result = await read(args);
                    const json = JSON.stringify(result);
                    const text = json.length > 100000
                        ? JSON.stringify({truncated: true, preview: json.slice(0, 100000)}) : json;
                    return {content: [{type: 'text', text}]};
                } catch (error) {
                    return {isError: true, content: [{type: 'text', text: error.status
                        ? error.message : 'Observatron could not read the requested capture.'}]};
                }
            });
        add('list_sessions', 'List synced and restored Observatron sessions from newest to oldest.',
            {limit, offset: z.number().int().nonnegative().default(0)}, queries.sessions);
        add('get_session', 'Read a session charter, environment, capture counts and tabs.',
            {sessionId}, queries.session);
        add('list_session_events', 'Browse one session timeline. Optionally start after a checkpoint or filter by tab, event type or time.',
            {sessionId, kind: kind.optional(), tab: z.string().max(100).optional(),
                from: z.number().int().optional().describe('Start time in epoch milliseconds'),
                to: z.number().int().optional().describe('End time in epoch milliseconds'),
                afterCheckpoint: eventId.optional(), before: cursor, after: cursor, limit}, queries.timeline);
        add('search_events', 'Search captured events for literal text across one or all sessions.',
            {q: z.string().trim().min(1).max(300), sessionId: sessionId.optional(), kind: kind.optional(),
                before: cursor, limit}, queries.search);
        add('get_event', 'Read one captured event in detail. Use includeBodies for captured HTTP text bodies and bodyOffset to read the next slice.',
            {sessionId, eventId, includeBodies: z.boolean().default(false),
                bodyOffset: z.number().int().nonnegative().default(0).describe('Next offset from the previous body slice')}, queries.event);
        add('compare_sessions', 'Compare the counts and grouped findings of two captured sessions.',
            {baseline: sessionId, candidate: sessionId}, queries.compare);
        add('list_checkpoints', 'List checkpoint notes with their original tab and time.',
            {sessionId, before: cursor, limit}, queries.checkpoints);
        add('list_saved_queries', 'Read the names and definitions of the server’s saved queries.',
            {}, queries.savedQueries);
        add('run_saved_query', 'Run an existing saved query over one session or between two checkpoints.',
            {sessionId, queryId: z.string().uuid(), fromCheckpoint: eventId.optional(), toCheckpoint: eventId.optional(),
                before: cursor, after: cursor, limit}, queries.query);
        try {
            await server.connect(transport);
            await transport.handleRequest(request, response, body);
        } finally {
            await server.close();
        }
    };
}
