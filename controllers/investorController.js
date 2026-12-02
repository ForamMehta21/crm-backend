const asyncHandler = require('express-async-handler');
const { prisma } = require('../config/db');
const { prepare } = require('../db/models');
const { toApi, many } = require('../db/serialize');
const { TENANT_NAME } = require('../db/includes');

const getInvestors = asyncHandler(async (req, res) => {
  const investors = await prisma.investor.findMany({ include: { tenant: TENANT_NAME }, orderBy: { createdAt: 'desc' } });
  res.json({
    success: true,
    count: investors.length,
    data: many('Investor', investors)
  });
});

const getInvestor = asyncHandler(async (req, res) => {
  const investor = await prisma.investor.findUnique({ where: { id: req.params.id } });

  if (investor) {
    res.json({
      success: true,
      data: toApi('Investor', investor)
    });
  } else {
    res.status(404);
    throw new Error('Investor not found');
  }
});

const createInvestor = asyncHandler(async (req, res) => {
  const { name, number, details } = req.body;

  const investor = await prisma.investor.create({
    data: prepare('Investor', { name, number, details })
  });

  res.status(201).json({
    success: true,
    data: toApi('Investor', investor)
  });
});

const updateInvestor = asyncHandler(async (req, res) => {
  const investor = await prisma.investor.findUnique({ where: { id: req.params.id } });

  if (investor) {
    const changes = {};
    if (req.body.name) changes.name = req.body.name;
    if (req.body.number) changes.number = req.body.number;
    if (req.body.details !== undefined) changes.details = req.body.details;

    const updatedInvestor = await prisma.investor.update({
      where: { id: investor.id },
      data: prepare('Investor', changes, { partial: true })
    });

    res.json({
      success: true,
      data: toApi('Investor', updatedInvestor)
    });
  } else {
    res.status(404);
    throw new Error('Investor not found');
  }
});

const deleteInvestor = asyncHandler(async (req, res) => {
  const investor = await prisma.investor.findUnique({ where: { id: req.params.id }, select: { id: true } });

  if (investor) {
    await prisma.investor.delete({ where: { id: investor.id } });
    res.json({
      success: true,
      message: 'Investor removed'
    });
  } else {
    res.status(404);
    throw new Error('Investor not found');
  }
});

module.exports = {
  getInvestors,
  getInvestor,
  createInvestor,
  updateInvestor,
  deleteInvestor
};
