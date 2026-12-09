/**
 * Vercel Node function entry.
 *
 * The whole app is one request handler, so every path is rewritten here.
 * Static workbench files live in src/public and are bundled with the function
 * through vercel.json#functions.includeFiles.
 */

import { dispatch } from '../src/server.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

export default function handler(request, response) {
  return dispatch(request, response);
}
