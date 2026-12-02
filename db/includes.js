// Prisma select/include presets that mirror the old Mongoose .populate(path, fields) calls.

const sel = (...fields) => Object.fromEntries(['id', ...fields].map((f) => [f, true]));

const ADMIN_PUBLIC = sel('email', 'role', 'name', 'tenantId', 'createdAt', 'updatedAt');

// Business name next to a record (shown to the super admin)
const TENANT_NAME = { select: sel('name') };
const ADMIN_NAME = { select: sel('name') };
const ADMIN_NAME_EMAIL = { select: sel('name', 'email') };

const COMMENT_ORDER = [{ position: 'asc' }, { addedAt: 'asc' }, { id: 'asc' }];

const categories = (...fields) => ({
  orderBy: { position: 'asc' },
  select: { propertyTypeId: true, position: true, propertyType: { select: sel(...fields) } },
});

// Lead list / create / update responses
const LEAD_BASIC = {
  propertyCategories: categories('name'),
  propertyCondition: { select: sel('name') },
  landmark: { select: sel('name', 'city', 'area') },
  assignedTo: ADMIN_NAME_EMAIL,
  createdBy: ADMIN_NAME_EMAIL,
  comments: { orderBy: COMMENT_ORDER },
  tenant: TENANT_NAME,
};

// Single lead view
const LEAD_DETAIL = {
  propertyCategories: categories('name', 'description'),
  propertyCondition: { select: sel('name', 'description') },
  landmark: { select: sel('name', 'city', 'area', 'description') },
  assignedTo: ADMIN_NAME_EMAIL,
  createdBy: ADMIN_NAME_EMAIL,
  comments: { orderBy: COMMENT_ORDER, include: { addedBy: ADMIN_NAME_EMAIL } },
  tenant: TENANT_NAME,
};

// 'fullName phoneNumber email leadStatus nextCallDate assignedTo' with assignedTo -> name
const LEAD_SUMMARY = {
  select: {
    ...sel('fullName', 'phoneNumber', 'email', 'leadStatus', 'nextCallDate', 'assignedToId'),
    assignedTo: ADMIN_NAME,
  },
};

// Lead rows that are referenced by id only (no populate), comments as stored
const LEAD_PLAIN = {
  propertyCategories: { orderBy: { position: 'asc' }, select: { propertyTypeId: true, position: true } },
  comments: { orderBy: COMMENT_ORDER },
};

// Mongo-style agent filter: leads the agent created or is assigned to
const agentScope = (admin) =>
  admin.role === 'agent' ? { OR: [{ createdById: admin.id }, { assignedToId: admin.id }] } : {};

module.exports = {
  sel,
  ADMIN_PUBLIC,
  TENANT_NAME,
  ADMIN_NAME,
  ADMIN_NAME_EMAIL,
  COMMENT_ORDER,
  LEAD_BASIC,
  LEAD_DETAIL,
  LEAD_SUMMARY,
  LEAD_PLAIN,
  agentScope,
};
