"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { createSession, stopSession } from "@/lib/api-client";

export async function startSession(formData: FormData): Promise<void> {
  const url = formData.get("url");
  if (typeof url !== "string" || url.trim() === "") redirect(`/?error=${encodeURIComponent("Paste a YouTube URL")}`);
  let id: string;
  try {
    id = (await createSession(url.trim())).id;
  } catch (error) {
    redirect(`/?error=${encodeURIComponent(error instanceof Error ? error.message : "Could not start the session")}`);
  }
  redirect(`/session/${id}`);
}

export async function stopSessionAction(formData: FormData): Promise<void> {
  const id = formData.get("id");
  if (typeof id !== "string") return;
  try {
    await stopSession(id);
  } catch (error) {
    redirect(`/session/${id}?error=${encodeURIComponent(error instanceof Error ? error.message : "Could not stop the session")}`);
  }
  revalidatePath(`/session/${id}`);
}
