const asyncHandler = require('express-async-handler');
const { prisma } = require('../config/db');
const { prepare } = require('../db/models');
const { toApi, many } = require('../db/serialize');

const getPropertyTypes = asyncHandler(async (req, res) => {
  const { category } = req.query;
  const where = category ? { category: String(category) } : {};
  const propertyTypes = await prisma.propertyType.findMany({ where, orderBy: { createdAt: 'desc' } });
  res.json({
    success: true,
    count: propertyTypes.length,
    data: many('PropertyType', propertyTypes)
  });
});

const getPropertyTypeById = asyncHandler(async (req, res) => {
  const propertyType = await prisma.propertyType.findUnique({ where: { id: req.params.id } });

  if (propertyType) {
    res.json({
      success: true,
      data: toApi('PropertyType', propertyType)
    });
  } else {
    res.status(404);
    throw new Error('Property type not found');
  }
});

const createPropertyType = asyncHandler(async (req, res) => {
  const { name, description, category } = req.body;

  const data = prepare('PropertyType', { name, description, category });
  const propertyTypeExists = await prisma.propertyType.findUnique({ where: { name: data.name } });

  if (propertyTypeExists) {
    res.status(400);
    throw new Error('Property type already exists');
  }

  const propertyType = await prisma.propertyType.create({ data });

  res.status(201).json({
    success: true,
    data: toApi('PropertyType', propertyType)
  });
});

const updatePropertyType = asyncHandler(async (req, res) => {
  const propertyType = await prisma.propertyType.findUnique({ where: { id: req.params.id } });

  if (propertyType) {
    const changes = {};
    ['name', 'description', 'category'].forEach((f) => {
      if (req.body[f]) changes[f] = req.body[f];
    });

    const updatedPropertyType = await prisma.propertyType.update({
      where: { id: propertyType.id },
      data: prepare('PropertyType', changes, { partial: true })
    });

    res.json({
      success: true,
      data: toApi('PropertyType', updatedPropertyType)
    });
  } else {
    res.status(404);
    throw new Error('Property type not found');
  }
});

const deletePropertyType = asyncHandler(async (req, res) => {
  const propertyType = await prisma.propertyType.findUnique({ where: { id: req.params.id }, select: { id: true } });

  if (propertyType) {
    // Removes it from leads' configuration lists; the leads themselves stay
    await prisma.propertyType.delete({ where: { id: propertyType.id } });
    res.json({
      success: true,
      message: 'Property type removed'
    });
  } else {
    res.status(404);
    throw new Error('Property type not found');
  }
});

module.exports = {
  getPropertyTypes,
  getPropertyTypeById,
  createPropertyType,
  updatePropertyType,
  deletePropertyType
};
