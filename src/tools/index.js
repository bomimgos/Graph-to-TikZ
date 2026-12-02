// The list of tools. Add a tool by importing it and listing it here.
// Tools marked `dock` live in the floating cell at the canvas's left edge (see
// dock.js) instead of the top toolbar; they are tools all the same — picking one
// changes what the mouse does, and its keyboard shortcut works.

import { lassoTool } from './lasso.js';
import { nodeTool } from './node.js';
import { lineTool } from './line.js';
import { trimTool } from './trim.js';
import { laserTool } from './laser.js';
import { markerTool } from './marker.js';
import { eraserTool } from './eraser.js';
import { bucketTool } from './bucket.js';

export const tools = [lassoTool, nodeTool, lineTool, trimTool, laserTool, markerTool, eraserTool, bucketTool];
export { lassoTool, nodeTool, lineTool, trimTool, laserTool, markerTool, eraserTool, bucketTool };
