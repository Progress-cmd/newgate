// Modèle de droits unique (docs/02-architecture.md §6, D-33) : relations façon Zanzibar.
import { z } from 'zod';

/**
 * Nombre maximal de niveaux parcourus sur une chaîne d'héritage (l'objet et 15 ancêtres) ou
 * d'appartenance (le sujet et 15 groupes englobants). Au-delà : refus.
 */
export const MAX_DEPTH = 16;

export const PERMISSIONS = ['owner', 'editor', 'commenter', 'viewer'] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const RELATIONS = [...PERMISSIONS, 'parent', 'member'] as const;
export type Relation = (typeof RELATIONS)[number];

/** Relations qui accordent une permission : owner ⊃ editor ⊃ commenter ⊃ viewer. */
export function impliedBy(permission: Permission): Permission[] {
  const order: readonly Permission[] = ['viewer', 'commenter', 'editor', 'owner'];
  return order.slice(order.indexOf(permission));
}

const typeSchema = z.string().regex(/^[a-z][a-z_]{1,30}$/);

export const objectRefSchema = z.object({ type: typeSchema, id: z.uuid() }).strict();
export type ObjectRef = z.infer<typeof objectRefSchema>;

export const subjectRefSchema = z
  .object({ type: typeSchema, id: z.uuid(), relation: z.literal('member').optional() })
  .strict()
  .refine((s) => s.relation === undefined || s.type === 'group', {
    error: 'seul un groupe peut être un ensemble de sujets (#member)',
  });
export type SubjectRef = z.infer<typeof subjectRefSchema>;

export const permissionSchema = z.enum(PERMISSIONS);

export const relationTupleSchema = z
  .object({ object: objectRefSchema, relation: z.enum(RELATIONS), subject: subjectRefSchema })
  .strict()
  .refine((t) => t.relation !== 'parent' || t.subject.relation === undefined, {
    error: 'parent désigne un objet, pas un ensemble de sujets',
  })
  .refine((t) => t.relation !== 'member' || t.object.type === 'group', {
    error: 'member ne s’applique qu’à un groupe',
  });
export type RelationTuple = z.infer<typeof relationTupleSchema>;
