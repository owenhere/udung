import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { DEFAULT_PROFILE_ROLES } from "@/lib/job-role";
import { ensureAndListProfileRoles } from "@/lib/profile-roles";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const roles = await ensureAndListProfileRoles();
    return NextResponse.json({ roles });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      {
        roles: DEFAULT_PROFILE_ROLES.map((name, sortOrder) => ({ name, sortOrder })),
      },
      { status: 200 }
    );
  }
}
