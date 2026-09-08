import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function POST(req: NextRequest) {
  try {
    const token = req.headers
      .get("authorization")
      ?.replace("Bearer ", "");

    if (!token) {
      return NextResponse.json(
        { error: "Non autorisé" },
        { status: 401 }
      );
    }

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser(token);

    if (authError || !user) {
      return NextResponse.json(
        { error: "Session invalide" },
        { status: 401 }
      );
    }

    const { subscription } = await req.json();

    if (!subscription?.endpoint) {
      return NextResponse.json(
        { error: "Abonnement push invalide" },
        { status: 400 }
      );
    }

    // Une preference d'actualites est liee au compte. Lorsqu'un
    // nouvel appareil est enregistre, il doit heriter du choix deja
    // active sur les autres appareils du meme utilisateur.
    const { data: existingSubscriptions, error: preferenceError } =
      await supabase
        .from("push_subscriptions")
        .select("news_enabled")
        .eq("user_id", user.id)
        .eq("enabled", true);

    if (preferenceError) {
      throw preferenceError;
    }

    const newsEnabled = (existingSubscriptions || []).some(
      (row) => row.news_enabled === true
    );

    const { error } = await supabase
      .from("push_subscriptions")
      .upsert(
        {
          user_id: user.id,
          endpoint: subscription.endpoint,
          subscription,
          enabled: true,
          news_enabled: newsEnabled,
          updated_at: new Date().toISOString(),
        },
        {
          onConflict: "endpoint",
        }
      );

    if (error) {
      throw error;
    }

    return NextResponse.json({
      success: true,
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : "Erreur inconnue";

    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}
