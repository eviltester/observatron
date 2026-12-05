import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod';
import project from '../package.json' with {type: 'json'};
import { browserActions } from './browser_control.js';

const sessionId = z.string().uuid().describe('Synced session ID from list_sessions');
const eventId = z.string().min(1).max(200);
const kind = z.enum(['action', 'page', 'request', 'console', 'review', 'finding', 'note', 'attachment', 'capture-gap', 'session']);
const limit = z.number().int().min(1).max(50).default(20);
const cursor = z.string().max(100).optional().describe('Next cursor returned by the previous page');
const storageHint = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};
const changeHint = {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false};

export function createObservatronMcp(queries, controls) {
    const readTools = [];
    const writeTools = [];
    const add = (name, description, inputSchema, run) => readTools.push({name, description, inputSchema, run, annotations: storageHint});
    const addWrite = (name, description, inputSchema, run, annotations = changeHint) =>
        writeTools.push({name, description, inputSchema, run, annotations});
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
    add('get_options', 'Read current Options from paired Chrome profiles. Use browserId to choose a profile.',
        {browserId: z.string().uuid().optional()}, controls.options);

    addWrite('create_note', 'Save a note directly to a synced session. It appears in the browser Notes collection when the paired extension connects.',
        {sessionId, text: z.string().trim().min(1).max(12000),
            type: z.enum(['note', 'question', 'todo', 'bug', 'checkpoint']).default('note'),
            pageUrl: z.string().url().max(2048).optional(), tab: z.string().max(100).optional(),
            attachmentIds: z.array(z.string().uuid()).max(20).optional(),
            requestId: z.string().uuid().optional().describe('Reuse this ID when retrying the same note')}, controls.createNote);
    addWrite('update_note', 'Edit the text, type, or open/closed status of a synced note. Unspecified fields stay as they are.',
        {sessionId, eventId, text: z.string().trim().min(1).max(12000).optional(),
            type: z.enum(['note', 'question', 'todo', 'bug', 'checkpoint']).optional(),
            status: z.enum(['open', 'closed']).optional(), closingNote: z.string().trim().max(12000).optional()}, controls.updateNote);
    addWrite('list_browser_controls', 'List the active monitored tab in each paired Chrome profile with MCP controls enabled, with its available actions.',
        {sessionId: sessionId.optional()}, controls.targets, storageHint);
    addWrite('end_session', 'End a synced session and stop its capture. Works when the browser is offline. The session and existing evidence remain available.',
        {sessionId}, controls.endSession);
    addWrite('run_browser_action', 'Start an Observatron action on an authorized page. Returns a receipt to check with get_browser_command. Region actions ask the user to select a region.',
        {targetId: z.string().uuid(), action: z.enum(browserActions),
            elementSource: z.enum(['active', 'devtools']).default('active'),
            saveWithNote: z.boolean().default(false).describe('Add a saved recording to the browser note draft'),
            monitor: z.enum(['traffic', 'network-errors', 'console']).optional().describe('Required for start_monitor, stop_monitor or clear_monitor'),
            trafficRules: z.string().max(16000).optional().describe('Rules for starting the Traffic monitor. Omit to use the side-panel rules.'),
            session: z.object({label: z.string().max(100).optional(), charter: z.string().max(12000).optional(),
                applicationEnvironment: z.string().max(120).optional(), applicationBuild: z.string().max(120).optional(),
                captureBodies: z.boolean().optional(), saveEventFiles: z.boolean().optional()}).optional()
                .describe('Fields for start_session or edit_session. Starting a session revokes the existing browser grant.')},
        controls.run);
    addWrite('get_browser_command', 'Check a browser action receipt for completion or an error.',
        {commandId: z.string().uuid()}, ({commandId}) => controls.status(commandId), storageHint);
    addWrite('update_options', 'Change specific Options in an authorized Chrome profile. Read get_options first. Returns a receipt to check with get_browser_command.',
        {targetId: z.string().uuid(), options: z.record(z.string().min(1).max(100), z.json())},
        args => controls.run({...args, action: 'update_options'}));

    const describe = ({name, description}) => ({name, description});
    return {
        catalog: {read: readTools.map(describe), write: writeTools.map(describe)},
        async serve(request, response, body, allowWrite) {
            const server = new McpServer({name: 'observatron', version: project.version});
            const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
            const tools = allowWrite ? [...readTools, ...writeTools] : readTools;
            for (const {name, description, inputSchema, run, annotations} of tools) {
                server.registerTool(name, {description, inputSchema, annotations}, async args => {
                    try {
                        const result = await run(args);
                        const json = JSON.stringify(result);
                        const text = json.length > 100000
                            ? JSON.stringify({truncated: true, preview: json.slice(0, 100000)}) : json;
                        return {content: [{type: 'text', text}]};
                    } catch (error) {
                        return {isError: true, content: [{type: 'text', text: error.status
                            ? error.message : 'Observatron could not complete the requested operation.'}]};
                    }
                });
            }
            try {
                await server.connect(transport);
                await transport.handleRequest(request, response, body);
            } finally {
                await server.close();
            }
        }
    };
}
