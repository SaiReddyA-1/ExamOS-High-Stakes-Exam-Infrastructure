import express, { Router } from "express";
import { eq, desc } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { registrationApi } from "@ph/contracts";
import { badRequest, notFound, requireRole } from "@ph/platform";
import { applications, photos } from "../db/schema.js";
import { updatePhoto } from "../usecases/update-photo.js";

const { PHOTO_MAX_BYTES } = registrationApi;
type MyApplication = registrationApi.MyApplication;

export function meRouter(db: NodePgDatabase): Router {
  const router = Router();
  router.use(requireRole("candidate"));

  router.get("/application", async (req, res) => {
    const candidateId = req.auth?.sub ?? "";
    // The caller's own id is in the query, so another candidate's application can never be returned.
    const [app] = await db.select().from(applications).where(eq(applications.candidateId, candidateId));
    if (!app) throw notFound("APPLICATION_NOT_FOUND", "not found");
    const [photo] = await db.select({ version: photos.version }).from(photos).where(eq(photos.candidateId, candidateId)).orderBy(desc(photos.version)).limit(1);
    const [first, second, third] = app.districtPrefs;
    const body: MyApplication = {
      candidateId: app.candidateId,
      name: app.name,
      dob: app.dob,
      phone: app.phone,
      whatsappOptIn: app.whatsappOptIn,
      districtPrefs: [first ?? "", second ?? "", third ?? ""],
      needs: { groundFloor: app.needGround, scribe: app.needScribe },
      postPrefs: app.postPrefs,
      feeCategory: app.feeCategory as MyApplication["feeCategory"],
      status: app.status as MyApplication["status"],
      appliedAt: app.appliedAt.toISOString(),
      confirmedAt: app.confirmedAt === null ? null : app.confirmedAt.toISOString(),
      photoVersion: photo?.version ?? null,
    };
    res.json(body);
  });

  router.put("/photo", express.raw({ type: ["image/png", "image/jpeg"], limit: PHOTO_MAX_BYTES }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw badRequest("IMAGE_REQUIRED", "send the image as the request body (image/png or image/jpeg)");
    res.json(await updatePhoto(db, req.auth?.sub ?? "", req.body));
  });

  return router;
}
