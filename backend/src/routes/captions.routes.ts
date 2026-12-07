import { Router } from "express";

import type { Queryable } from "../db";
import * as captions from "../repositories/captions";

/** GET /sessions/:id/caption-frames/:frameId: the crop a caption name came from, as the speaker drawer shows it. */
export function captionsRouter({ db }: { db: Queryable }): Router {
  const router = Router();
  router.get("/:id/caption-frames/:frameId", async (req, res, next) => {
    try {
      const frameId = Number(req.params.frameId);
      const image = Number.isSafeInteger(frameId) && frameId > 0 ? await captions.frameImage(db, req.params.id, frameId) : null;
      if (!image) {
        res.status(404).json({ error: "frame not found" });
        return;
      }
      // A frame never changes once stored.
      res.type("image/jpeg").set("cache-control", "private, max-age=86400").send(image);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
