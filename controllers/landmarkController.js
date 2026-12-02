const asyncHandler = require('express-async-handler');
const { prisma } = require('../config/db');
const { prepare } = require('../db/models');
const { toApi, many } = require('../db/serialize');

const getLandmarks = asyncHandler(async (req, res) => {
  const { city, area } = req.query;
  const where = {};

  if (city) where.city = { contains: String(city), mode: 'insensitive' };
  if (area) where.area = { contains: String(area), mode: 'insensitive' };

  const landmarks = await prisma.landmark.findMany({ where, orderBy: { createdAt: 'desc' } });
  res.json({
    success: true,
    count: landmarks.length,
    data: many('Landmark', landmarks)
  });
});

const getLandmarkById = asyncHandler(async (req, res) => {
  const landmark = await prisma.landmark.findUnique({ where: { id: req.params.id } });

  if (landmark) {
    res.json({
      success: true,
      data: toApi('Landmark', landmark)
    });
  } else {
    res.status(404);
    throw new Error('Landmark not found');
  }
});

const createLandmark = asyncHandler(async (req, res) => {
  const { name, city, area, description } = req.body;

  const landmark = await prisma.landmark.create({
    data: prepare('Landmark', { name, city, area, description })
  });

  res.status(201).json({
    success: true,
    data: toApi('Landmark', landmark)
  });
});

const updateLandmark = asyncHandler(async (req, res) => {
  const landmark = await prisma.landmark.findUnique({ where: { id: req.params.id } });

  if (landmark) {
    const changes = {};
    ['name', 'city', 'area', 'description'].forEach((f) => {
      if (req.body[f]) changes[f] = req.body[f];
    });

    const updatedLandmark = await prisma.landmark.update({
      where: { id: landmark.id },
      data: prepare('Landmark', changes, { partial: true })
    });

    res.json({
      success: true,
      data: toApi('Landmark', updatedLandmark)
    });
  } else {
    res.status(404);
    throw new Error('Landmark not found');
  }
});

const deleteLandmark = asyncHandler(async (req, res) => {
  const landmark = await prisma.landmark.findUnique({ where: { id: req.params.id }, select: { id: true } });

  if (landmark) {
    await prisma.landmark.delete({ where: { id: landmark.id } });
    res.json({
      success: true,
      message: 'Landmark removed'
    });
  } else {
    res.status(404);
    throw new Error('Landmark not found');
  }
});

module.exports = {
  getLandmarks,
  getLandmarkById,
  createLandmark,
  updateLandmark,
  deleteLandmark
};
