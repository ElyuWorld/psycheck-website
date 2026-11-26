import { formatDisplayDate, formatDisplayTime } from "@/lib/types";
import {
  sendFollowUpScheduledEmail,
  sendSessionDoneEmail,
} from "@/lib/email";
import { isUuid, publicErrorMessage, requireStaff } from "@/lib/api-auth";
import { rateLimitResponse } from "@/lib/rate-limit";
import { sanitizeText } from "@/lib/sanitize";

type FollowUpBody = {
  appointmentId?: string;
  followUp?: boolean;
  date?: string;
  time?: string;
};

export async function POST(request: Request) {
  const limited = rateLimitResponse(request, 20, 60_000);
  if (limited) {
    return limited;
  }

  const auth = await requireStaff(request);
  if ("error" in auth) {
    return auth.error;
  }

  let body: FollowUpBody;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const appointmentId = body.appointmentId?.trim() || "";

  if (!isUuid(appointmentId)) {
    return Response.json({ error: "Missing appointment id" }, { status: 400 });
  }

  const { data: appointment, error: appointmentError } = await auth.supabase
    .from("appointments")
    .select("*")
    .eq("id", appointmentId)
    .single();

  if (appointmentError || !appointment) {
    return Response.json({ error: "Appointment not found" }, { status: 404 });
  }

  try {
    if (body.followUp) {
      const date = sanitizeText(body.date, 10);
      const time = sanitizeText(body.time, 20);

      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !time) {
        return Response.json(
          { error: "Follow-up date and time are required." },
          { status: 400 }
        );
      }

      await sendFollowUpScheduledEmail({
        studentName: appointment.student_name,
        studentEmail: appointment.email,
        date: formatDisplayDate(date),
        time: formatDisplayTime(time),
      });

      return Response.json({ ok: true, followUp: true });
    }

    await sendSessionDoneEmail({
      studentName: appointment.student_name,
      studentEmail: appointment.email,
    });

    return Response.json({ ok: true, followUp: false });
  } catch (error) {
    return Response.json({ error: publicErrorMessage(error) }, { status: 500 });
  }
}
