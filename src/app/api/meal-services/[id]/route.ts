import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { getMealServiceById, updateMealService, deleteMealService } from "@/lib/data/meal-services";
import { MealServiceUpdateSchema } from "@/lib/validators/meal-services";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
    const auth = await requirePermission("meals:read");
    if ("response" in auth) return auth.response;

  try {
    const { id } = await params;
    const serviceId = parseInt(id, 10);

    const data = await getMealServiceById(serviceId);

    if (!data) {
      return NextResponse.json(
        { ok: false, error: "Meal service not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({ ok: true, data });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e.message },
      { status: 500 }
    );
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
    const auth = await requirePermission("meals:write");
    if ("response" in auth) return auth.response;

  try {
    const { id } = await params;
    const serviceId = parseInt(id, 10);
    const body = await req.json();

    const parsed = MealServiceUpdateSchema.parse({ ...body, id: serviceId });

    const updated = await updateMealService(serviceId, parsed);

    return NextResponse.json({ ok: true, data: updated });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e.message },
      { status: 400 }
    );
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
    const auth = await requirePermission("meals:delete");
    if ("response" in auth) return auth.response;

  try {
    const { id } = await params;
    const serviceId = parseInt(id, 10);

    await deleteMealService(serviceId);

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e.message },
      { status: 500 }
    );
  }
}
