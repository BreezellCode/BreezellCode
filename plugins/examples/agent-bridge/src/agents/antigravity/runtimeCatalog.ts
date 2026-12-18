/*
 * agy can silently drop an entire declaration when its documentation is long.
 * Keep the actual schema on the wire. The editor owns the complete definitions,
 * including the commands and skills permitted on this particular turn.
 */
import type { BreezellTool } from '../../core/turn';
import type { OwnTool } from '../../core/tools';

function conciseSchema(schema: unknown): unknown {
	if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
	const copy = { ...schema } as Record<string, unknown>;
	if (typeof copy.description === 'string' && copy.description.length > 60) delete copy.description;
	if (copy.properties && typeof copy.properties === 'object') {
		copy.properties = Object.fromEntries(Object.entries(copy.properties).map(([name, param]) => [name, conciseSchema(param)]));
	}
	if (copy.items) copy.items = conciseSchema(copy.items);
	return copy;
}

function summary(tool: BreezellTool): string {
	const text = tool.description?.trim() || tool.name;
	const first = text.split(/(?<=[.!?。！？])(?:\s+|$)|\r?\n/, 1)[0];
	return first.length <= 200 ? first : first.slice(0, 195).replace(/\s+\S*$/, '') + '…';
}

export function runtimeCatalog(listed: readonly BreezellTool[]): { declarations: BreezellTool[]; help: OwnTool } {
	const declarations = listed.map(tool => ({ name: tool.name, description: summary(tool), inputSchema: conciseSchema(tool.inputSchema) }));
	const help: OwnTool = {
		name: 'tool_help',
		description: 'Get full Breezell instructions and parameter details for one offered tool. Use its short name, e.g. browser. This only returns documentation.',
		inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
		async run({ name }) {
			const tool = listed.find(item => item.name === name);
			if (!tool) return { text: 'No such tool in this turn.', isError: true };
			return { text: [tool.description || tool.name, JSON.stringify(tool.inputSchema)].join('\n') };
		},
	};
	return { declarations, help };
}
