"use client";

import Image from "next/image";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  SERVICE_LABELS,
  formatDisplayTime,
  toAppointmentView,
  type AppointmentMode,
  type AppointmentStatus,
  type AppointmentView,
  type Availability,
} from "@/lib/types";
import {
  PARSU_STUDENT_EMAIL_HTML_PATTERN,
  PARSU_STUDENT_EMAIL_SUFFIX,
  isParsuStudentEmail,
} from "@/lib/parsu-email";
import { sanitizeEmail, sanitizeMultiline, sanitizeText } from "@/lib/sanitize";
import { safeHttpUrl } from "@/lib/safe-url";

type StudentProfile = {
  fullName: string;
  studentId: string;
  email: string;
  yearLevel: string;
};

export default function BookingPage() {
  const router = useRouter();
  const [showAlert, setShowAlert] = useState(false);
  const [emailNotice, setEmailNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [userId, setUserId] = useState<string | null>(null);
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [service, setService] = useState("");
  const [reason, setReason] = useState("");
  const [referralName, setReferralName] = useState("");
  const [referralStudentNumber, setReferralStudentNumber] = useState("");
  const [referralGmail, setReferralGmail] = useState("");
  const [referralCause, setReferralCause] = useState("");
  const [referralSession, setReferralSession] = useState<
    "" | "Face to Face" | "Online"
  >("");
  const [slots, setSlots] = useState<Availability[]>([]);
  const [selectedDate, setSelectedDate] = useState("");
  const [selectedSlotId, setSelectedSlotId] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [history, setHistory] = useState<AppointmentView[]>([]);

  useEffect(() => {
    async function checkAuth() {
      try {
        const supabase = createClient();

        const {
          data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
          router.replace("/login");
          return;
        }

        const { data: profile, error: profileError } = await supabase
          .from("profiles")
          .select("role, full_name, student_id, email, year_level")
          .eq("id", user.id)
          .single();

        if (profile?.role === "counselor" || profile?.role === "admin") {
          router.replace("/admin-dashboard");
          return;
        }

        if (profileError || !profile) {
          setError(
            "Your account was found, but no student profile exists yet."
          );
          setCheckingAuth(false);
          return;
        }

        setUserId(user.id);
        setStudent({
          fullName: profile.full_name?.trim() || "Student",
          studentId: profile.student_id?.trim() || "",
          email: profile.email || user.email || "",
          yearLevel: profile.year_level || "",
        });

        const { data: historyData } = await supabase
          .from("appointments")
          .select("*")
          .eq("student_user_id", user.id)
          .order("created_at", { ascending: false });

        setHistory((historyData || []).map(toAppointmentView));

        const { data: availabilityData, error: availabilityError } =
          await supabase
            .from("availability")
            .select("*")
            .order("date", { ascending: true })
            .order("start_time", { ascending: true });

        if (availabilityError) {
          setError(availabilityError.message);
        } else {
          setSlots(
            (availabilityData || [])
              .filter((slot) => slot.counselor_id)
              .map((slot) => ({
                ...slot,
                date: String(slot.date).slice(0, 10),
              }))
          );
        }

        setCheckingAuth(false);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Supabase is not configured. Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local"
        );
        setCheckingAuth(false);
      }
    }

    checkAuth();
  }, [router]);

  const visibleSlots = useMemo(
    () =>
      slots.filter((slot) =>
        slotMatchesService(slot, service, referralSession)
      ),
    [slots, service, referralSession]
  );

  const bookableSlots = useMemo(
    () => visibleSlots.filter((slot) => isUpcomingDate(slot.date)),
    [visibleSlots]
  );

  const slotsForSelectedDate = useMemo(
    () => bookableSlots.filter((slot) => slot.date === selectedDate),
    [bookableSlots, selectedDate]
  );

  const selectedSlot =
    slotsForSelectedDate.find((slot) => slot.id === selectedSlotId) || null;

  const missingFields = useMemo(
    () =>
      getMissingRequiredFields({
        service,
        reason,
        selectedDate,
        selectedSlotId,
        referralName,
        referralStudentNumber,
        referralGmail,
        referralCause,
        referralSession,
      }),
    [
      service,
      reason,
      selectedDate,
      selectedSlotId,
      referralName,
      referralStudentNumber,
      referralGmail,
      referralCause,
      referralSession,
    ]
  );

  const missingIds = useMemo(
    () => new Set(missingFields.map((field) => field.id)),
    [missingFields]
  );

  function fieldClass(id: string) {
    return bookingInputClass(attempted && missingIds.has(id));
  }

  async function loadHistory(studentUserId: string) {
    try {
      const supabase = createClient();
      const { data } = await supabase
        .from("appointments")
        .select("*")
        .eq("student_user_id", studentUserId)
        .order("created_at", { ascending: false });

      setHistory((data || []).map(toAppointmentView));
    } catch {
      // Keep the booking form usable even if history cannot load.
    }
  }

  async function handleLogout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setAttempted(true);
    setError("");
    setEmailNotice("");

    if (missingFields.length > 0) {
      document
        .getElementById(missingFields[0].id)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    if (!student?.fullName) {
      setError("Your registered name could not be loaded. Please log in again.");
      return;
    }

    setLoading(true);

    const form = e.currentTarget;
    const data = new FormData(form);

    const serviceValue = sanitizeText(data.get("service") || service, 40);
    const reasonValue = sanitizeText(data.get("reason") || reason, 80);
    const extraMessage = sanitizeMultiline(data.get("message") || "", 1000);
    const referredName = sanitizeText(data.get("referralName") || "", 120);
    const referredStudentNumber = sanitizeText(
      data.get("referralStudentNumber") || "",
      40
    );
    const referredGmail = sanitizeEmail(data.get("referralGmail") || "");
    const referredCause = sanitizeMultiline(data.get("referralCause") || "", 500);
    const referredSession = sanitizeText(
      data.get("referralSession") || referralSession,
      20
    );

    if (serviceValue === "referral" && !isParsuStudentEmail(referredGmail)) {
      setError(
        `Use the referred student's ParSU email ending in ${PARSU_STUDENT_EMAIL_SUFFIX}.`
      );
      setLoading(false);
      return;
    }

    if (!selectedSlot) {
      setError("Please select an available time.");
      setLoading(false);
      return;
    }

    const appointmentType = SERVICE_LABELS[serviceValue] || serviceValue;
    const mode: AppointmentMode =
      serviceValue === "referral"
        ? referredSession === "Online"
          ? "Online"
          : "In-person"
        : selectedSlot.mode === "Online"
          ? "Online"
          : "In-person";
    const date = selectedSlot.date;
    const timeLabel = formatDisplayTime(selectedSlot.start_time);

    const referralNotes =
      serviceValue === "referral"
        ? [
            "Referral details:",
            `Name: ${referredName}`,
            `Student number: ${referredStudentNumber}`,
            `Gmail: ${referredGmail}`,
            `Session: ${referredSession}`,
            `Cause of referring: ${referredCause}`,
          ].join("\n")
        : "";

    const combinedMessage = [referralNotes, extraMessage]
      .filter(Boolean)
      .join("\n\n");

    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        setError("Please log in again before requesting an appointment.");
        setLoading(false);
        return;
      }

      const { data: created, error: insertError } = await supabase
        .from("appointments")
        .insert({
          student_user_id: user.id,
          student_name: student.fullName,
          student_id: student.studentId || "N/A",
          email: student.email,
          year_level: student.yearLevel || null,
          appointment_type: appointmentType,
          mode,
          preferred_date: date,
          preferred_time: timeLabel,
          reason: reasonValue,
          message: combinedMessage || null,
          status: "Pending",
        })
        .select("id")
        .single();

      if (insertError || !created) {
        setError(insertError?.message || "Failed to submit appointment.");
        return;
      }

      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();

        const response = await fetch("/api/notify-appointment-request", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session?.access_token || ""}`,
          },
          body: JSON.stringify({
            appointmentId: created.id,
            referral:
              serviceValue === "referral"
                ? {
                    name: referredName,
                    email: referredGmail,
                  }
                : undefined,
          }),
        });

        const payload = (await response.json()) as {
          error?: string;
          referredEmailed?: boolean;
          referredEmailError?: string;
        };

        if (!response.ok) {
          setEmailNotice(
            payload.error ||
              "Your request was saved, but the confirmation email could not be sent."
          );
        } else if (payload.referredEmailError) {
          setEmailNotice(
            `A no-reply confirmation was sent to ${student.email}. The referred student email could not be sent.`
          );
        } else if (payload.referredEmailed) {
          setEmailNotice(
            `A no-reply confirmation was sent to ${student.email}, and a referral notice was sent to ${referredGmail}.`
          );
        } else {
          setEmailNotice(
            `A no-reply confirmation was sent to ${student.email}.`
          );
        }
      } catch {
        setEmailNotice(
          "Your request was saved, but the confirmation email could not be sent."
        );
      }

      form.reset();
      setService("");
      setReason("");
      setReferralName("");
      setReferralStudentNumber("");
      setReferralGmail("");
      setReferralCause("");
      setReferralSession("");
      setSelectedDate("");
      setSelectedSlotId("");
      setAttempted(false);
      setShowAlert(true);
      await loadHistory(user.id);
    } catch (err) {
      const messageText =
        err instanceof Error ? err.message : "Failed to submit appointment.";
      setError(messageText);
    } finally {
      setLoading(false);
    }
  }

  if (checkingAuth) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-white">
        <p className="text-sm text-gray-500">Loading booking form...</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-white">
      <header className="fixed inset-x-0 top-0 z-40 w-full border-b border-gray-100 bg-white">
        <nav className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 md:h-20 md:px-6">
          <div className="flex min-w-0 items-center">
            <Image
              src="/logo.png"
              alt="PsyCheck Logo"
              width={55}
              height={55}
              priority
              className="h-10 w-10 object-contain md:h-[55px] md:w-[55px]"
            />
            <div className="ml-3 min-w-0">
              <h1 className="text-lg font-semibold text-[#087f3e]">PsyCheck</h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            {student && (
              <div className="hidden text-right sm:block">
                <p className="text-sm font-semibold text-gray-900">
                  {student.fullName}
                </p>
                <p className="text-xs text-gray-500">Student</p>
              </div>
            )}

            {student && (
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#087f3e] text-sm font-semibold text-white md:h-10 md:w-10">
                {student.fullName.charAt(0).toUpperCase()}
              </div>
            )}

            <button
              type="button"
              onClick={handleLogout}
              className="rounded-lg bg-[#087f3e] px-3 py-2 text-xs font-medium text-white transition hover:bg-[#066b34] sm:px-4 sm:py-2.5 sm:text-sm"
            >
              Logout
            </button>
          </div>
        </nav>
      </header>

      <div className="h-16 md:h-20" aria-hidden="true" />

      <section className="overflow-x-hidden bg-[#f7faf8] px-4 py-8 md:px-6 md:py-14">
        <div className="mx-auto max-w-4xl">
          <div className="mb-8 text-center md:mb-10">
            <h2 className="text-2xl font-semibold text-gray-900 md:text-3xl">
              Book an Appointment
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-gray-500">
              {student
                ? `Welcome, ${student.fullName}. Your registered name is already on this request.`
                : "Schedule a psychosocial support appointment with our team."}
            </p>
          </div>

          <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm md:p-8">
            <form
              className="space-y-7"
              onSubmit={handleSubmit}
              noValidate
            >
              <div>
                <h3 className="text-lg font-semibold text-gray-900">
                  Student Information
                </h3>
                <p className="mt-1 text-sm text-gray-500">
                  This information was taken from your PsyCheck registration.
                </p>
              </div>

              <div className="rounded-xl border border-green-100 bg-green-50 p-5">
                <p className="text-xs font-medium uppercase tracking-wide text-[#087f3e]">
                  Logged in as
                </p>
                <p className="mt-1 text-xl font-semibold text-gray-900">
                  {student?.fullName || "Student"}
                </p>

                <div className="mt-4 grid gap-4 sm:grid-cols-3">
                  <div>
                    <p className="text-xs text-gray-500">Student ID</p>
                    <p className="mt-1 text-sm font-medium text-gray-800">
                      {student?.studentId || "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Email</p>
                    <p className="mt-1 break-all text-sm font-medium text-gray-800">
                      {student?.email || "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Year Level</p>
                    <p className="mt-1 text-sm font-medium text-gray-800">
                      {student?.yearLevel || "—"}
                    </p>
                  </div>
                </div>
              </div>

              <div className="border-t border-gray-100 pt-7">
                <h3 className="text-lg font-semibold text-gray-900">
                  Appointment Details
                </h3>
                <p className="mt-1 text-sm text-gray-500">
                  Choose your preferred appointment schedule. Fields marked *
                  are required. Additional Reasons is optional.
                </p>
              </div>

              <div>
                <label
                  htmlFor="service"
                  className="mb-2 block text-sm font-medium text-gray-700"
                >
                  Appointment Service
                  <span className="ml-1 text-red-500">*</span>
                </label>
                <select
                  id="service"
                  name="service"
                  required
                  value={service}
                  onChange={(e) => {
                    const next = e.target.value;
                    setService(next);
                    setSelectedDate("");
                    setSelectedSlotId("");
                    if (next !== "referral") {
                      setReferralName("");
                      setReferralStudentNumber("");
                      setReferralGmail("");
                      setReferralCause("");
                      setReferralSession("");
                    }
                  }}
                  className={fieldClass("service")}
                >
                  <option value="" disabled>
                    Select appointment service
                  </option>
                  {Object.entries(SERVICE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              {service === "referral" && (
                <div className="space-y-5 rounded-xl border border-green-100 bg-green-50 p-5">
                  <div>
                    <h4 className="text-base font-semibold text-gray-900">
                      Referral Information
                    </h4>
                    <p className="mt-1 text-sm text-gray-500">
                      Fill this out only for the student you are referring.
                    </p>
                  </div>

                  <div className="grid gap-5 md:grid-cols-2">
                    <div>
                      <label
                        htmlFor="referralName"
                        className="mb-2 block text-sm font-medium text-gray-700"
                      >
                        Name
                        <span className="ml-1 text-red-500">*</span>
                      </label>
                      <input
                        id="referralName"
                        name="referralName"
                        type="text"
                        required
                        minLength={1}
                        value={referralName}
                        onChange={(e) => setReferralName(e.target.value)}
                        placeholder="Enter the student's name"
                        className={fieldClass("referralName")}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="referralStudentNumber"
                        className="mb-2 block text-sm font-medium text-gray-700"
                      >
                        Student Number
                        <span className="ml-1 text-red-500">*</span>
                      </label>
                      <input
                        id="referralStudentNumber"
                        name="referralStudentNumber"
                        type="text"
                        required
                        minLength={1}
                        value={referralStudentNumber}
                        onChange={(e) =>
                          setReferralStudentNumber(e.target.value)
                        }
                        placeholder="Enter student number"
                        className={fieldClass("referralStudentNumber")}
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="referralSession"
                      className="mb-2 block text-sm font-medium text-gray-700"
                    >
                      Session
                      <span className="ml-1 text-red-500">*</span>
                    </label>
                    <select
                      id="referralSession"
                      name="referralSession"
                      required
                      value={referralSession}
                      onChange={(e) => {
                        const next = e.target.value as
                          | ""
                          | "Face to Face"
                          | "Online";
                        setReferralSession(next);
                        setSelectedDate("");
                        setSelectedSlotId("");
                      }}
                      className={fieldClass("referralSession")}
                    >
                      <option value="" disabled>
                        Select session
                      </option>
                      <option value="Face to Face">Face to Face</option>
                      <option value="Online">Online</option>
                    </select>
                    <p className="mt-1.5 text-xs text-gray-500">
                      Choose whether this referral will be face to face or
                      online.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="referralGmail"
                      className="mb-2 block text-sm font-medium text-gray-700"
                    >
                      Gmail of the person being referred
                      <span className="ml-1 text-red-500">*</span>
                    </label>
                    <input
                      id="referralGmail"
                      name="referralGmail"
                      type="email"
                      required
                      value={referralGmail}
                      onChange={(e) => setReferralGmail(e.target.value)}
                      placeholder={`juan.delacruz${PARSU_STUDENT_EMAIL_SUFFIX}`}
                      pattern={PARSU_STUDENT_EMAIL_HTML_PATTERN}
                      title={`Must end with ${PARSU_STUDENT_EMAIL_SUFFIX}`}
                      className={fieldClass("referralGmail")}
                    />
                    <p className="mt-1.5 text-xs text-gray-500">
                      Required format: yourname{PARSU_STUDENT_EMAIL_SUFFIX}
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="referralCause"
                      className="mb-2 block text-sm font-medium text-gray-700"
                    >
                      Cause of Referring
                      <span className="ml-1 text-red-500">*</span>
                    </label>
                    <textarea
                      id="referralCause"
                      name="referralCause"
                      required
                      minLength={1}
                      rows={3}
                      value={referralCause}
                      onChange={(e) => setReferralCause(e.target.value)}
                      placeholder="Explain why this student is being referred..."
                      className={`${fieldClass("referralCause")} resize-none`}
                    />
                  </div>
                </div>
              )}

              {service && (
                <>
              <div id="schedule-date">
                <h3 className="text-lg font-semibold text-gray-900">
                  Available Schedule
                  <span className="ml-1 text-red-500">*</span>
                </h3>
                <p className="mt-1 text-sm text-gray-500">
                  Choose a date and time posted by a counselor. Unavailable
                  dates cannot be selected.
                </p>
                <input
                  className="sr-only"
                  tabIndex={-1}
                  aria-label="Preferred date"
                  value={selectedDate}
                  onChange={() => undefined}
                  required
                />
                <input
                  className="sr-only"
                  tabIndex={-1}
                  aria-label="Preferred time"
                  value={selectedSlotId}
                  onChange={() => undefined}
                  required
                />
              </div>

              {attempted && missingIds.has("schedule-date") && (
                <p className="text-sm text-red-600">
                  Please select an available date.
                </p>
              )}
              {attempted &&
                selectedDate &&
                missingIds.has("schedule-time") && (
                  <p className="text-sm text-red-600">
                    Please select an available time.
                  </p>
                )}

              {bookableSlots.length === 0 ? (
                <div className="rounded-xl border border-amber-100 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                  No available dates for this appointment type. Try another
                  type, or wait for a counselor to add a matching schedule.
                </div>
              ) : (
                <BookingCalendar
                  availableDates={
                    new Set(bookableSlots.map((slot) => slot.date))
                  }
                  selectedDate={selectedDate}
                  onSelectDate={(date) => {
                    setSelectedDate(date);
                    setSelectedSlotId("");
                  }}
                />
              )}

              {selectedDate && (
                <div id="schedule-time">
                  <p className="mb-3 text-sm font-medium text-gray-700">
                    Available times for{" "}
                    {new Date(`${selectedDate}T00:00:00`).toLocaleDateString(
                      "en-US",
                      {
                        weekday: "long",
                        month: "long",
                        day: "numeric",
                        year: "numeric",
                      }
                    )}
                  </p>

                  {slotsForSelectedDate.length === 0 ? (
                    <p className="text-sm text-gray-500">
                      No times are available on this date.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                      {slotsForSelectedDate.map((slot) => {
                        const label = `${formatDisplayTime(slot.start_time)} – ${formatDisplayTime(slot.end_time)}`;
                        const active = selectedSlotId === slot.id;

                        return (
                          <button
                            key={slot.id}
                            type="button"
                            onClick={() => setSelectedSlotId(slot.id)}
                            className={`rounded-xl border px-4 py-3 text-left text-sm font-medium transition sm:w-auto sm:text-center ${
                              active
                                ? "border-[#087f3e] bg-[#087f3e] text-white"
                                : "border-gray-200 bg-white text-gray-700 hover:border-[#087f3e] hover:bg-green-50"
                            }`}
                          >
                            {label}
                            <span className="mt-1 block text-[11px] font-normal opacity-80">
                              {slot.appointment_type} · {slot.mode}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {selectedSlot && (
                <div className="rounded-xl border border-green-100 bg-green-50 px-4 py-3 text-sm text-[#087f3e]">
                  Selected: {formatDisplayTime(selectedSlot.start_time)} –{" "}
                  {formatDisplayTime(selectedSlot.end_time)} ({selectedSlot.mode}
                  )
                </div>
              )}
                </>
              )}

              <div>
                <label
                  htmlFor="reason"
                  className="mb-2 block text-sm font-medium text-gray-700"
                >
                  Reason for Appointment
                  <span className="ml-1 text-red-500">*</span>
                </label>
                <select
                  id="reason"
                  name="reason"
                  required
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className={fieldClass("reason")}
                >
                  <option value="" disabled>
                    Select an option
                  </option>
                  <option value="academic">Academic Concerns</option>
                  <option value="personal">Personal Concerns</option>
                  <option value="relationships">
                    Relationship / Social Concerns
                  </option>
                  <option value="general">General Consultation</option>
                  <option value="other">Other</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="message"
                  className="mb-2 block text-sm font-medium text-gray-700"
                >
                  Additional Reasons
                  <span className="ml-1 font-normal text-gray-400">
                    (Optional)
                  </span>
                </label>
                <textarea
                  id="message"
                  name="message"
                  rows={4}
                  placeholder="You may add extra details here. This field is optional."
                  className="w-full resize-none rounded-lg border border-gray-300 px-4 py-3 text-sm outline-none transition focus:border-[#087f3e] focus:ring-2 focus:ring-green-100"
                />
              </div>

              <div className="rounded-lg bg-green-50 p-4">
                <p className="text-xs leading-5 text-gray-600">
                  Your information should only be collected and handled according
                  to your institution&apos;s privacy policies and applicable
                  data-protection requirements.
                </p>
              </div>

              {attempted && missingFields.length > 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
                  <p className="font-medium">
                    Please fill out these required fields:
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {missingFields.map((field) => (
                      <li key={`${field.id}-${field.label}`}>
                        <a
                          href={`#${field.id}`}
                          className="underline decoration-red-300 underline-offset-2 hover:text-red-700"
                        >
                          {field.label}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
                  {error}
                </div>
              )}

              <div className="flex justify-end border-t border-gray-100 pt-6">
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-lg bg-[#087f3e] px-7 py-3.5 text-sm font-medium text-white transition hover:bg-[#066b34] disabled:cursor-not-allowed disabled:opacity-70 sm:w-auto"
                >
                  {loading ? "Submitting..." : "Request Appointment"}
                </button>
              </div>
            </form>
          </div>

          <div className="mt-6 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm md:p-8">
            <h3 className="text-lg font-semibold text-gray-900">
              Appointment History
            </h3>
            <p className="mt-1 text-sm text-gray-500">
              Your previous and current appointment requests.
            </p>

            {history.length === 0 ? (
              <p className="mt-5 text-sm text-gray-500">
                You have not requested an appointment yet.
              </p>
            ) : (
              <div className="mt-5 divide-y divide-gray-100 rounded-xl border border-gray-100">
                {history.map((appointment) => {
                  const meetingHref = safeHttpUrl(appointment.meetingLink);

                  return (
                  <div key={appointment.id} className="p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-900">
                          {appointment.appointmentType}
                        </p>
                        <p className="mt-1 text-sm text-gray-600">
                          {appointment.date} · {appointment.time}
                        </p>
                        <p className="mt-1 text-xs text-gray-500">
                          {appointment.mode === "Online"
                            ? "Online"
                            : "Face to Face"}
                          {appointment.reason
                            ? ` · ${reasonLabel(appointment.reason)}`
                            : ""}
                        </p>
                      </div>
                      <HistoryStatusBadge status={appointment.status} />
                    </div>

                    {meetingHref && (
                      <a
                        href={meetingHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-3 inline-flex text-sm font-medium text-[#087f3e] hover:underline"
                      >
                        Open meeting link
                      </a>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {showAlert && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 text-center shadow-2xl sm:p-8">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-green-100">
              <svg
                className="h-8 w-8 text-[#087f3e]"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2.5}
                  d="M5 13l4 4L19 7"
                />
              </svg>
            </div>

            <h2 className="mt-5 text-2xl font-semibold text-gray-900">
              Your Appointment was Submitted
            </h2>

            <p className="mt-3 text-sm leading-6 text-gray-500">
              {student
                ? `Thanks, ${student.fullName}. Your appointment request has been saved.`
                : "Your appointment request has been saved to the PsyCheck database."}{" "}
              Please wait for the administrator to review your request.
            </p>

            {emailNotice && (
              <p className="mt-3 text-sm leading-6 text-gray-500">
                {emailNotice}
              </p>
            )}

            <div className="mt-5 rounded-lg bg-green-50 px-4 py-3">
              <p className="text-sm font-medium text-[#087f3e]">
                Appointment Status: Pending
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowAlert(false)}
              className="mt-6 w-full rounded-lg bg-[#087f3e] px-5 py-3 text-sm font-medium text-white transition hover:bg-[#066b34]"
            >
              Okay
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

function reasonLabel(reason: string) {
  const labels: Record<string, string> = {
    academic: "Academic Concerns",
    personal: "Personal Concerns",
    relationships: "Relationship / Social Concerns",
    general: "General Consultation",
    other: "Other",
  };

  return labels[reason] || reason;
}

function HistoryStatusBadge({
  status,
}: {
  status: AppointmentStatus;
}) {
  const styles = {
    Pending: "bg-yellow-50 text-yellow-700",
    Confirmed: "bg-blue-50 text-blue-700",
    Rescheduled: "bg-orange-50 text-orange-700",
    Completed: "bg-green-50 text-green-700",
    Cancelled: "bg-red-50 text-red-700",
  };

  return (
    <span
      className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium ${styles[status]}`}
    >
      {status}
    </span>
  );
}

function bookingInputClass(invalid: boolean) {
  return `w-full rounded-lg border bg-white px-4 py-3 text-sm outline-none transition focus:border-[#087f3e] focus:ring-2 focus:ring-green-100 ${
    invalid ? "border-red-400" : "border-gray-300"
  }`;
}

function getMissingRequiredFields({
  service,
  reason,
  selectedDate,
  selectedSlotId,
  referralName,
  referralStudentNumber,
  referralGmail,
  referralCause,
  referralSession,
}: {
  service: string;
  reason: string;
  selectedDate: string;
  selectedSlotId: string;
  referralName: string;
  referralStudentNumber: string;
  referralGmail: string;
  referralCause: string;
  referralSession: "" | "Face to Face" | "Online";
}) {
  const missing: Array<{ id: string; label: string }> = [];

  if (!service) {
    missing.push({ id: "service", label: "Appointment Service" });
  }

  if (service === "referral") {
    if (!referralName.trim()) {
      missing.push({
        id: "referralName",
        label: "Name of the person being referred",
      });
    }
    if (!referralStudentNumber.trim()) {
      missing.push({ id: "referralStudentNumber", label: "Student Number" });
    }
    if (!referralSession) {
      missing.push({ id: "referralSession", label: "Session" });
    }
    if (!referralGmail.trim()) {
      missing.push({
        id: "referralGmail",
        label: "Gmail of the person being referred",
      });
    } else if (!isParsuStudentEmail(referralGmail.trim())) {
      missing.push({
        id: "referralGmail",
        label: `Gmail of the person being referred (must end with ${PARSU_STUDENT_EMAIL_SUFFIX})`,
      });
    }
    if (!referralCause.trim()) {
      missing.push({ id: "referralCause", label: "Cause of Referring" });
    }
  }

  if (service && !selectedDate) {
    missing.push({ id: "schedule-date", label: "Available date" });
  }

  if (service && !selectedSlotId) {
    missing.push({
      id: selectedDate ? "schedule-time" : "schedule-date",
      label: "Available time",
    });
  }

  if (!reason) {
    missing.push({ id: "reason", label: "Reason for Appointment" });
  }

  return missing;
}

function isUpcomingDate(date: string) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(`${date}T00:00:00`) >= today;
}

function slotMatchesService(
  slot: Availability,
  service: string,
  referralSession: "" | "Face to Face" | "Online" = ""
) {
  if (!service) return true;

  const label = SERVICE_LABELS[service];
  if (slot.appointment_type !== label) return false;

  if (service === "referral" && referralSession) {
    const expectedMode: AppointmentMode =
      referralSession === "Online" ? "Online" : "In-person";
    return slot.mode === expectedMode;
  }

  return true;
}

function BookingCalendar({
  availableDates,
  selectedDate,
  onSelectDate,
}: {
  availableDates: Set<string>;
  selectedDate: string;
  onSelectDate: (date: string) => void;
}) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const [cursor, setCursor] = useState(
    () => new Date(today.getFullYear(), today.getMonth(), 1)
  );

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const monthLabel = cursor.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: Array<{ date: string; day: number; inMonth: boolean } | null> =
    [];

  for (let i = 0; i < firstDay; i += 1) {
    cells.push(null);
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    cells.push({ date, day, inMonth: true });
  }

  while (cells.length % 7 !== 0) {
    cells.push(null);
  }

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-5">
      <div className="mb-4 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setCursor(new Date(year, month - 1, 1))}
          className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-gray-200 text-lg text-gray-600 hover:bg-gray-50"
        >
          ‹
        </button>
        <p className="text-sm font-semibold text-gray-900">{monthLabel}</p>
        <button
          type="button"
          onClick={() => setCursor(new Date(year, month + 1, 1))}
          className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-gray-200 text-lg text-gray-600 hover:bg-gray-50"
        >
          ›
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase tracking-wide text-gray-400">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label) => (
          <div key={label} className="py-2">
            <span className="sm:hidden">{label.charAt(0)}</span>
            <span className="hidden sm:inline">{label}</span>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {cells.map((cell, index) => {
          if (!cell) {
            return <div key={`empty-${index}`} className="h-11" />;
          }

          const available = availableDates.has(cell.date);
          const selected = selectedDate === cell.date;
          const isPast = new Date(`${cell.date}T00:00:00`) < today;
          const clickable = available && !isPast;

          return (
            <button
              key={cell.date}
              type="button"
              disabled={!clickable}
              onClick={() => onSelectDate(cell.date)}
              className={`h-11 rounded-xl text-sm font-medium transition ${
                selected
                  ? "bg-[#087f3e] text-white"
                  : clickable
                    ? "bg-green-50 text-[#087f3e] hover:bg-green-100"
                    : "cursor-not-allowed text-gray-300"
              }`}
            >
              {cell.day}
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap gap-4 text-xs text-gray-500">
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rounded bg-green-50 ring-1 ring-[#087f3e]" />
          Available
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rounded bg-[#087f3e]" />
          Selected
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rounded bg-gray-100" />
          Unavailable
        </span>
      </div>
    </div>
  );
}
