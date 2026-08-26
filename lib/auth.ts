import { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { getDb } from "./db";
import { collections } from "./db";
import { ObjectId } from "mongodb";
import { normalizeUserRole, roleToIsAdmin } from "./roles";
import type { UserRole } from "@/types";

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) return null;
        const db = await getDb();
        const user = await db.collection(collections.users).findOne({
          email: credentials.email.toLowerCase(),
        });
        if (!user || !user.password) return null;
        if (user.banned) return null;
        const valid = await bcrypt.compare(credentials.password, user.password);
        if (!valid) return null;

        const role = normalizeUserRole(user as { role?: unknown; isAdmin?: unknown });
        const isAdmin = roleToIsAdmin(role);
        // Backfill role + keep isAdmin in sync for legacy docs
        if (user.role !== role || user.isAdmin !== isAdmin) {
          await db.collection(collections.users).updateOne(
            { _id: user._id },
            { $set: { role, isAdmin, updatedAt: new Date() } }
          );
        }

        return {
          id: user._id.toString(),
          email: user.email,
          role,
          isAdmin,
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.email = user.email;
        token.role = (user as { role?: UserRole }).role;
        token.isAdmin = (user as { isAdmin?: boolean }).isAdmin;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        (session.user as { id?: string }).id = token.id as string;
        (session.user as { role?: UserRole }).role = token.role as UserRole;
        (session.user as { isAdmin?: boolean }).isAdmin = token.isAdmin as boolean;
      }
      return session;
    },
  },
  pages: {
    signIn: "/auth",
  },
  session: { strategy: "jwt", maxAge: 30 * 24 * 60 * 60 },
  secret: process.env.NEXTAUTH_SECRET,
};

export async function getUserIdByEmail(email: string): Promise<ObjectId | null> {
  const db = await getDb();
  const user = await db.collection(collections.users).findOne({ email: email.toLowerCase() });
  return user ? (user._id as ObjectId) : null;
}
