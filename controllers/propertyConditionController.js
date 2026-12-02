const asyncHandler = require('express-async-handler');
const { prisma } = require('../config/db');
const { prepare } = require('../db/models');
const { toApi, many } = require('../db/serialize');

const getPropertyConditions = asyncHandler(async (req, res) => {
  const propertyConditions = await prisma.propertyCondition.findMany({ orderBy: { createdAt: 'desc' } });
  res.json({
    success: true,
    count: propertyConditions.length,
    data: many('PropertyCondition', propertyConditions)
  });
});

const getPropertyConditionById = asyncHandler(async (req, res) => {
  const propertyCondition = await prisma.propertyCondition.findUnique({ where: { id: req.params.id } });

  if (propertyCondition) {
    res.json({
      success: true,
      data: toApi('PropertyCondition', propertyCondition)
    });
  } else {
    res.status(404);
    throw new Error('Property condition not found');
  }
});

const createPropertyCondition = asyncHandler(async (req, res) => {
  const { name, description } = req.body;

  const data = prepare('PropertyCondition', { name, description });
  const propertyConditionExists = await prisma.propertyCondition.findUnique({ where: { name: data.name } });

  if (propertyConditionExists) {
    res.status(400);
    throw new Error('Property condition already exists');
  }

  const propertyCondition = await prisma.propertyCondition.create({ data });

  res.status(201).json({
    success: true,
    data: toApi('PropertyCondition', propertyCondition)
  });
});

const updatePropertyCondition = asyncHandler(async (req, res) => {
  const propertyCondition = await prisma.propertyCondition.findUnique({ where: { id: req.params.id } });

  if (propertyCondition) {
    const changes = {};
    if (req.body.name) changes.name = req.body.name;
    if (req.body.description) changes.description = req.body.description;

    const updatedPropertyCondition = await prisma.propertyCondition.update({
      where: { id: propertyCondition.id },
      data: prepare('PropertyCondition', changes, { partial: true })
    });

    res.json({
      success: true,
      data: toApi('PropertyCondition', updatedPropertyCondition)
    });
  } else {
    res.status(404);
    throw new Error('Property condition not found');
  }
});

const deletePropertyCondition = asyncHandler(async (req, res) => {
  const propertyCondition = await prisma.propertyCondition.findUnique({ where: { id: req.params.id }, select: { id: true } });

  if (propertyCondition) {
    // Leads that used this condition keep existing; their condition becomes empty
    await prisma.propertyCondition.delete({ where: { id: propertyCondition.id } });
    res.json({
      success: true,
      message: 'Property condition removed'
    });
  } else {
    res.status(404);
    throw new Error('Property condition not found');
  }
});

module.exports = {
  getPropertyConditions,
  getPropertyConditionById,
  createPropertyCondition,
  updatePropertyCondition,
  deletePropertyCondition
};
