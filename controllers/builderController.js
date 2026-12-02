const asyncHandler = require('express-async-handler');
const { prisma } = require('../config/db');
const { prepare } = require('../db/models');
const { toApi, many } = require('../db/serialize');
const { TENANT_NAME } = require('../db/includes');

const getBuilders = asyncHandler(async (req, res) => {
  const builders = await prisma.builder.findMany({ include: { tenant: TENANT_NAME }, orderBy: { createdAt: 'desc' } });
  res.json({
    success: true,
    count: builders.length,
    data: many('Builder', builders)
  });
});

const getBuilder = asyncHandler(async (req, res) => {
  const builder = await prisma.builder.findUnique({ where: { id: req.params.id } });

  if (builder) {
    res.json({
      success: true,
      data: toApi('Builder', builder)
    });
  } else {
    res.status(404);
    throw new Error('Builder not found');
  }
});

const createBuilder = asyncHandler(async (req, res) => {
  const { name, number, companyName, runningProjects, upcomingProjects, completedProjects, remarks } = req.body;

  const data = prepare('Builder', {
    name,
    number,
    companyName,
    runningProjects: runningProjects || [],
    upcomingProjects: upcomingProjects || [],
    completedProjects: completedProjects || [],
    remarks
  });
  const builder = await prisma.builder.create({ data });

  res.status(201).json({
    success: true,
    data: toApi('Builder', builder)
  });
});

const updateBuilder = asyncHandler(async (req, res) => {
  const builder = await prisma.builder.findUnique({ where: { id: req.params.id } });

  if (builder) {
    const changes = {};
    if (req.body.name) changes.name = req.body.name;
    if (req.body.number) changes.number = req.body.number;
    if (req.body.companyName) changes.companyName = req.body.companyName;
    ['runningProjects', 'upcomingProjects', 'completedProjects', 'remarks'].forEach((f) => {
      if (req.body[f] !== undefined) changes[f] = req.body[f];
    });

    const data = prepare('Builder', changes, { partial: true });
    const updatedBuilder = await prisma.builder.update({ where: { id: builder.id }, data });

    res.json({
      success: true,
      data: toApi('Builder', updatedBuilder)
    });
  } else {
    res.status(404);
    throw new Error('Builder not found');
  }
});

const deleteBuilder = asyncHandler(async (req, res) => {
  const builder = await prisma.builder.findUnique({ where: { id: req.params.id }, select: { id: true } });

  if (builder) {
    await prisma.builder.delete({ where: { id: builder.id } });
    res.json({
      success: true,
      message: 'Builder removed'
    });
  } else {
    res.status(404);
    throw new Error('Builder not found');
  }
});

module.exports = {
  getBuilders,
  getBuilder,
  createBuilder,
  updateBuilder,
  deleteBuilder
};
