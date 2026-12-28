import type { Kind } from '../core/kinds';
import document from './document.json';
import pdf from './pdf.json';
import picture from './picture.json';
import sheet from './sheet.json';
import slides from './slides.json';

interface Field {
	type?: string | string[];
	description?: string;
	enum?: readonly (string | number)[];
	items?: Field;
	properties?: Record<string, Field>;
	anyOf?: Field[];
}
interface Form {
	about: string;
	needs: string[];
	fields: Record<string, Field>;
}
const FORMS: Record<Kind, Form> = { sheet, document, pdf, slides, picture } as Record<Kind, Form>;
const typeOf = (field: Field): string =>
	field.enum
		? field.enum.join(' | ')
		: field.anyOf
			? field.anyOf.map(typeOf).join(' or ')
			: field.properties
				? `{${Object.entries(field.properties)
						.map(([name, inner]) => `${name}${typeOf(inner) === 'string' ? '' : `: ${typeOf(inner)}`}`)
						.join(', ')}}`
				: field.type === 'array'
					? `list of ${field.items ? typeOf(field.items) : 'values'}`
					: field.type === undefined
						? 'any'
						: [field.type]
								.flat()
								.map(type => (type === 'boolean' ? 'true or false' : type))
								.join(' or ');
/** The actions of office_edit for one kind of file. They are long, so the agent gets them when it needs them and not with every message. */
export function how(kind: Kind): string {
	const { about, fields } = FORMS[kind];
	const { action, ...rest } = fields;
	const plain = new Map<string, string[]>();
	const told: string[] = [];
	for (const [name, field] of Object.entries(rest)) {
		if (field.description) {
			told.push(`- ${name} (${typeOf(field)}): ${field.description}`);
		} else {
			const type = typeOf(field);
			plain.set(type, [...(plain.get(type) ?? []), name]);
		}
	}
	return [
		`office_edit for this kind of file. ${about}`,
		`Each edit is {"action": …} with the fields it needs. Actions: ${action.enum!.join(', ')}.${action.description ? ` ${action.description}` : ''}`,
		'Fields; the actions they belong to stand first where it is not plain:',
		...told,
		...[...plain].map(([type, names]) => `- ${names.join(', ')} (${type})`),
	].join('\n');
}
/** What this kind of file has no action for is said with the ones there are. */
export const actionsOf = (kind: Kind): readonly string[] => FORMS[kind].fields.action.enum as readonly string[];
