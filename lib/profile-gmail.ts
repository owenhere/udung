import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";

export interface ProfileGmailConnection {
  email: string;
  refreshToken: string;
  connectedAt: Date;
}

export interface ProfileGmailStatus {
  connected: boolean;
  email?: string;
  connectedAt?: string;
}

export async function getProfileGmailConnection(
  profileId: string
): Promise<ProfileGmailConnection | null> {
  if (!ObjectId.isValid(profileId)) return null;
  const db = await getDb();
  const doc = await db.collection(collections.profiles).findOne(
    { _id: new ObjectId(profileId) },
    { projection: { gmailConnection: 1 } }
  );
  const conn = doc?.gmailConnection as ProfileGmailConnection | undefined;
  if (!conn?.refreshToken?.trim() || !conn.email?.trim()) return null;
  return {
    email: conn.email.trim().toLowerCase(),
    refreshToken: conn.refreshToken.trim(),
    connectedAt: conn.connectedAt instanceof Date ? conn.connectedAt : new Date(conn.connectedAt),
  };
}

export async function setProfileGmailConnection(
  profileId: string,
  connection: { email: string; refreshToken: string }
): Promise<void> {
  if (!ObjectId.isValid(profileId)) {
    throw new Error("Invalid profile ID");
  }
  const db = await getDb();
  const result = await db.collection(collections.profiles).updateOne(
    { _id: new ObjectId(profileId) },
    {
      $set: {
        gmailConnection: {
          email: connection.email.trim().toLowerCase(),
          refreshToken: connection.refreshToken.trim(),
          connectedAt: new Date(),
        },
        updatedAt: new Date(),
      },
    }
  );
  if (result.matchedCount === 0) {
    throw new Error("Profile not found");
  }
}

export async function clearProfileGmailConnection(profileId: string): Promise<void> {
  if (!ObjectId.isValid(profileId)) {
    throw new Error("Invalid profile ID");
  }
  const db = await getDb();
  await db.collection(collections.profiles).updateOne(
    { _id: new ObjectId(profileId) },
    { $unset: { gmailConnection: "" }, $set: { updatedAt: new Date() } }
  );
}

export async function getProfileGmailStatus(profileId: string): Promise<ProfileGmailStatus> {
  const conn = await getProfileGmailConnection(profileId);
  if (!conn) return { connected: false };
  return {
    connected: true,
    email: conn.email,
    connectedAt: conn.connectedAt.toISOString(),
  };
}
