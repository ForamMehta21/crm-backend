/**
 * Field rules that reproduce what the old Mongoose schemas did on save:
 * unknown fields dropped (strict mode), type casting, trim / lowercase, required,
 * enum and regex checks, with Mongoose-style error messages.
 *
 * prepare('Lead', req.body)                  -> data for prisma.lead.create (required checked)
 * prepare('Lead', req.body, { partial: true }) -> data for prisma.lead.update (only given fields)
 *
 * Keys in the result are Prisma field names (e.g. `assignedTo` -> `assignedToId`).
 * Fields marked `virtual` (lead.propertyCategory) keep their API name; the caller handles them.
 */

const EMAIL_RE = /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/;
const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

const ENUMS = {
  role: ['superadmin', 'admin', 'agent'],
  leadType: ['Buyer', 'Broker', 'Seller'],
  propertyType: ['Residential Rent', 'Residential Sell', 'Commercial Rent', 'Commercial Sell'],
  leadStatus: ['New', 'Attempted 1', 'Attempted 2', 'Attempted 3', 'Follow-up', 'unqualified', 'warm', 'hot',
    'site visit planned', 'site visit done', 'booked', 'booked somewhere else'],
  purposeOfBuying: ['Personal Use', 'Investment', 'Second Home', 'Gift'],
  propertyPreference: ['New', 'Resell'],
  ageOfProperty: ['Under Construction', '01-05', '5-10', '11-15', '15-25', '25+'],
  timelineToBuy: ['0-15 days', '15-25 days', '25-30 days', '30-60 days', '90+ days'],
  propertyTypeCategory: ['Residential', 'Commercial'],
  notificationType: ['daily_followup', 'call_today', 'call_reminder'],
  waCategory: ['MARKETING', 'UTILITY', 'AUTHENTICATION'],
  waTemplateStatus: ['APPROVED', 'PENDING', 'REJECTED'],
  waCampaignStatus: ['DRAFT', 'SCHEDULED', 'RUNNING', 'COMPLETED', 'FAILED'],
  waMessageStatus: ['PENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'REPLIED'],
};

const str = (extra = {}) => ({ type: 'string', trim: true, ...extra });

const MODELS = {
  Tenant: {
    name: str({ required: 'Business name is required' }),
    waPhoneNumberId: str(),
    waBusinessAccountId: str(),
    waWebhookVerifyToken: str(),
    metaApiVersion: str(),
    gmailUser: str({ lowercase: true, match: [EMAIL_RE, 'Please provide a valid Gmail address'] }),
    notifyEmail: str(),
  },
  Admin: {
    email: str({ required: 'Email is required', lowercase: true, match: [EMAIL_RE, 'Please provide a valid email'] }),
    password: { type: 'string', required: 'Password is required', minlength: 6 },
    role: { type: 'string', enum: ENUMS.role },
    name: { type: 'string', required: 'Name is required' },
  },
  Builder: {
    name: str({ required: 'Builder name is required' }),
    number: str({ required: 'Phone number is required' }),
    companyName: str({ required: 'Company name is required' }),
    runningProjects: { type: 'stringArray' },
    upcomingProjects: { type: 'stringArray' },
    completedProjects: { type: 'stringArray' },
    remarks: str(),
  },
  Investor: {
    name: str({ required: 'Investor name is required' }),
    number: str({ required: 'Phone number is required' }),
    details: str(),
  },
  Landmark: {
    name: str({ required: 'Landmark name is required' }),
    city: str({ required: 'City is required' }),
    area: str({ required: 'Area is required' }),
    description: str(),
  },
  PropertyCondition: {
    name: str({ required: 'Property condition name is required' }),
    description: str(),
  },
  PropertyType: {
    name: str({ required: 'Property type name is required' }),
    description: str(),
    category: { type: 'string', required: 'Category is required', enum: ENUMS.propertyTypeCategory },
  },
  Lead: {
    leadType: { type: 'string', enum: ENUMS.leadType },
    fullName: str(),
    phoneNumber: str({ required: 'Phone number is required' }),
    email: str({ lowercase: true, match: [EMAIL_RE, 'Please provide a valid email'] }),
    city: str(),
    budget: { type: 'number' },
    ref: str(),
    propertyType: { type: 'string', enum: ENUMS.propertyType },
    propertyCategory: { type: 'idArray', virtual: true },
    propertyCondition: { type: 'id', column: 'propertyConditionId' },
    preferredLocation: str(),
    landmark: { type: 'id', column: 'landmarkId' },
    leadStatus: { type: 'string', enum: ENUMS.leadStatus },
    assignedTo: { type: 'id', column: 'assignedToId' },
    createdBy: { type: 'id', column: 'createdById' },
    remarks: str(),
    nextCallDate: { type: 'date' },
    purposeOfBuying: { type: 'string', enum: ENUMS.purposeOfBuying },
    propertyPreference: str({ enum: ENUMS.propertyPreference }),
    ageOfProperty: str({ enum: ENUMS.ageOfProperty }),
    timelineToBuy: str({ enum: ENUMS.timelineToBuy }),
  },
  WaCampaign: {
    name: str({ required: 'Campaign name is required' }),
    templateId: { type: 'id', required: 'Template is required' },
    scheduledAt: { type: 'date' },
    status: { type: 'string', enum: ENUMS.waCampaignStatus },
  },
};

class ValidationError extends Error {
  constructor(modelName, errors) {
    super(`${modelName} validation failed: ${errors.map(([p, m]) => `${p}: ${m}`).join(', ')}`);
    this.name = 'ValidationError';
    this.errors = Object.fromEntries(errors);
  }
}

const castError = (kind, value, path) =>
  `Cast to ${kind} failed for value "${typeof value === 'object' ? JSON.stringify(value) : value}" (type ${typeof value}) at path "${path}"`;

const isEmpty = (v) => v === undefined || v === null || v === '';

const castId = (value, path, errors) => {
  if (isEmpty(value)) return null;
  const raw = typeof value === 'object' && value._id ? value._id : value;
  const s = String(raw);
  if (!OBJECT_ID_RE.test(s)) {
    errors.push([path, castError('ObjectId', value, path)]);
    return undefined;
  }
  return s.toLowerCase();
};

const castValue = (rule, value, path, errors) => {
  switch (rule.type) {
    case 'string': {
      if (value === undefined || value === null) return null;
      if (typeof value === 'object') {
        errors.push([path, castError('string', value, path)]);
        return undefined;
      }
      let s = String(value);
      if (rule.trim) s = s.trim();
      if (rule.lowercase) s = s.toLowerCase();
      return s;
    }
    case 'number': {
      if (isEmpty(value)) return null;
      const n = Number(value);
      if (Number.isNaN(n) || typeof value === 'boolean' || typeof value === 'object') {
        errors.push([path, castError('Number', value, path)]);
        return undefined;
      }
      return n;
    }
    case 'date': {
      if (isEmpty(value)) return null;
      const d = value instanceof Date ? value : new Date(value);
      if (Number.isNaN(d.getTime())) {
        errors.push([path, castError('date', value, path)]);
        return undefined;
      }
      return d;
    }
    case 'boolean':
      return isEmpty(value) ? null : Boolean(value);
    case 'id':
      return castId(value, path, errors);
    case 'idArray': {
      const list = Array.isArray(value) ? value : isEmpty(value) ? [] : [value];
      return list.map((v, i) => castId(v, `${path}.${i}`, errors)).filter(Boolean);
    }
    case 'stringArray': {
      const list = Array.isArray(value) ? value : isEmpty(value) ? [] : [value];
      return list.filter((v) => v !== undefined && v !== null).map((v) => String(v).trim());
    }
    default:
      return value;
  }
};

const prepare = (modelName, input = {}, { partial = false } = {}) => {
  const rules = MODELS[modelName];
  if (!rules) throw new Error(`Unknown model ${modelName}`);
  const data = {};
  const errors = [];

  for (const [path, rule] of Object.entries(rules)) {
    const present = Object.prototype.hasOwnProperty.call(input, path) && input[path] !== undefined;
    if (!present) {
      if (!partial && rule.required) errors.push([path, rule.required]);
      continue;
    }
    const value = castValue(rule, input[path], path, errors);
    if (value === undefined) continue;

    if (rule.required && (value === null || value === '')) {
      errors.push([path, rule.required]);
      continue;
    }
    if (rule.enum && value !== null && value !== undefined && !rule.enum.includes(value)) {
      errors.push([path, `\`${value}\` is not a valid enum value for path \`${path}\`.`]);
      continue;
    }
    if (rule.match && value && !rule.match[0].test(value)) {
      errors.push([path, rule.match[1]]);
      continue;
    }
    if (rule.minlength && typeof value === 'string' && value.length < rule.minlength) {
      errors.push([path, `Path \`${path}\` (\`${value}\`) is shorter than the minimum allowed length (${rule.minlength}).`]);
      continue;
    }
    data[rule.virtual ? path : rule.column || path] = value;
  }

  if (errors.length) throw new ValidationError(modelName, errors);
  return data;
};

const isObjectId = (v) => typeof v === 'string' && OBJECT_ID_RE.test(v);

module.exports = { ENUMS, MODELS, EMAIL_RE, prepare, ValidationError, isObjectId };
