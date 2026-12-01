import { Router } from "express";
import {
  getAdminExhibitionsController,
  getPublishedExhibitionsController,
  getExhibitionBySlugController,
  publishExhibitionController,
  updateExhibitionController,
  unpublishExhibitionController
} from "../controller/exhibitions.controller";
import { verifyUser } from "../middleware/auth.middleware";
import { createExhibitionController } from "../controller/exhibitions.controller";
import {deleteExhibitionController} from "../controller/exhibitions.controller"
import { requireRole } from "../middleware/authorize";
import { getSectionNarrationController } from "../controller/narration.controller";
import { narrationLimiter } from "../middleware/rateLimit.middleware";

const router = Router();

router.get("/", getPublishedExhibitionsController);
router.get("/admin",verifyUser,requireRole("admin", "super admin"),getAdminExhibitionsController,);
router.get(
  "/:slug/narration/:sectionId",
  narrationLimiter,
  getSectionNarrationController,
);
router.get("/:slug", getExhibitionBySlugController);
router.post("/", verifyUser, requireRole("admin", "super admin"),createExhibitionController);
router.patch("/:id/publish",verifyUser,requireRole("admin", "super admin"), publishExhibitionController);
router.patch("/:id/unpublish", verifyUser, requireRole("admin", "super admin"), unpublishExhibitionController);
router.delete("/:id",verifyUser,requireRole("admin", "super admin"),deleteExhibitionController);
router.patch("/:id", verifyUser, requireRole("admin", "super admin"), updateExhibitionController);

export default router;
