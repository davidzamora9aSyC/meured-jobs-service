export type MeuredContext = {
  authUserId: string;
  productSubjectId?: string;
  activeProduct: string;
  activeProductRole: string;
};

export function getMeuredContext(headers: Record<string, string | undefined>): MeuredContext {
  const authUserId = headers['x-auth-user-id'];
  const activeProduct = headers['x-active-product'];
  const activeProductRole = headers['x-active-product-role'];
  const productSubjectId = headers['x-product-subject-id'];
  const status = headers['x-product-access-status'];
  const roles = ['DOCTOR', 'STUDENT', 'RESEARCHER', 'MEDICAL_ENTITY', 'ENTITY_ADMIN', 'ADMIN'];
  if (!authUserId?.trim() || activeProduct !== 'MEURED' || !activeProductRole || !roles.includes(activeProductRole) || (status && status !== 'ACTIVE')) {
    throw new Error('Contexto MeuRed requerido');
  }
  return { authUserId, activeProduct, activeProductRole, productSubjectId };
}

