import "next-auth";

declare module "next-auth" {
  interface User {
    id: string;
    email?: string | null;
    isAdmin?: boolean;
  }

  interface Session {
    user: {
      id: string;
      email?: string | null;
      isAdmin?: boolean;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string;
    isAdmin?: boolean;
  }
}
