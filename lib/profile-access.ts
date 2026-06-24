import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";

export async function userCanAccessProfile(
  userEmail: string,
  profileId: string
): Promise<boolean> {
  if (!ObjectId.isValid(profileId)) return false;
  const db = await getDb();
  const user = await db.collection(collections.users).findOne({
    email: userEmail.toLowerCase(),
  });
  if (!user) return false;
  if ((user as { isAdmin?: boolean }).isAdmin) return true;
  const accessible = (user.accessibleProfiles ?? []) as ObjectId[];
  return accessible.some((pid) => pid.toString() === profileId);
}
