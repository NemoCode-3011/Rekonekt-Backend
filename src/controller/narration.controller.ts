import type { Request, Response } from "express";
import {
  getSectionNarrationService,
  NarrationServiceError,
} from "../service/narration.service";
import { sendResponse } from "../utils/response";

export const getSectionNarrationController = async (
  req: Request,
  res: Response,
) => {
  const slug = typeof req.params.slug === "string" ? req.params.slug : "";
  if (!slug) {
    return sendResponse(
      res,
      400,
      "Invalid exhibition slug",
      null,
      "INVALID_EXHIBITION_SLUG",
    );
  }

  const sectionId = Number(req.params.sectionId);
  if (!Number.isSafeInteger(sectionId) || sectionId <= 0) {
    return sendResponse(
      res,
      400,
      "Invalid section ID",
      null,
      "INVALID_SECTION_ID",
    );
  }

  try {
    const narration = await getSectionNarrationService(slug, sectionId);
    return sendResponse(
      res,
      200,
      "Exhibition section narration is ready",
      narration,
    );
  } catch (error) {
    if (error instanceof NarrationServiceError) {
      return sendResponse(
        res,
        error.statusCode,
        error.message,
        null,
        error.code,
      );
    }

    console.error("Failed to prepare exhibition narration:", error);
    return sendResponse(
      res,
      502,
      "Could not prepare exhibition narration",
      null,
      "NARRATION_FAILED",
    );
  }
};
