const { Prisma } = require('@prisma/client');

// Prisma reports the unique columns that clashed; map them back to the API field names
const COLUMN_TO_FIELD = {
  phone_number: 'phoneNumber',
  dedupe_key: 'dedupeKey',
  meta_template_id: 'metaTemplateId',
  wa_phone_number_id: 'waPhoneNumberId',
};

const duplicateMessage = (field, value, table) => {
  if (field === 'phoneNumber') return `A lead with this phone number (${value}) already exists.`;
  if (table === 'admins' && field === 'email') return 'User already exists with this email';
  if (table === 'tenants' && field === 'name') return `A business named "${value}" already exists.`;
  if (field === 'waPhoneNumberId') return 'This WhatsApp phone number ID is already used by another business.';
  return `A record with this ${field} (${value}) already exists.`;
};

const errorHandler = (err, req, res, next) => {
  // Unique constraint violation (was MongoDB duplicate key error 11000)
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    const target = err.meta?.target;
    // Per-tenant unique keys start with tenant_id; the other column is the meaningful one
    const columns = (Array.isArray(target) ? target : [String(target || 'field')]).filter((c) => c !== 'tenant_id');
    const column = columns[0] || 'field';
    const field = COLUMN_TO_FIELD[column] || column;
    const value = req.body?.[field] ?? '';
    const table = { Tenant: 'tenants', Admin: 'admins' }[err.meta?.modelName] || '';
    res.status(409).json({ success: false, message: duplicateMessage(field, value, table) });
    return;
  }

  // Foreign key points to a record that does not exist
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
    res.status(400).json({
      success: false,
      message: `Referenced record not found (${err.meta?.field_name || 'reference'})`,
    });
    return;
  }

  // Record to update/delete not found (also: it belongs to another business)
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
    res.status(404).json({ success: false, message: 'Record not found' });
    return;
  }

  const statusCode = err.statusCode || (res.statusCode === 200 ? 500 : res.statusCode);
  res.status(statusCode);
  res.json({
    success: false,
    message: err.message,
    stack: process.env.NODE_ENV === 'production' ? null : err.stack
  });
};

const notFound = (req, res, next) => {
  const error = new Error(`Not Found - ${req.originalUrl}`);
  res.status(404);
  next(error);
};

module.exports = { errorHandler, notFound };
