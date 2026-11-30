import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy — Studiq",
  description: "How Studiq collects, uses and protects your information.",
  alternates: { canonical: "/privacy" },
};

// Public page (no login). Linked from the Google OAuth consent screen, which
// requires a privacy policy URL on an authorized domain to publish the app.
export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-gray-50 py-12 px-4">
      <article className="mx-auto max-w-2xl bg-white rounded-2xl shadow-sm p-8 space-y-8 text-gray-700 leading-relaxed">
        <section dir="rtl" lang="he" className="space-y-4">
          <h1 className="text-2xl font-bold text-gray-900">מדיניות פרטיות — Studiq</h1>
          <p className="text-sm text-gray-500">עודכן לאחרונה: נובמבר 2026</p>

          <h2 className="text-lg font-semibold text-gray-900">איזה מידע אנחנו שומרים</h2>
          <ul className="list-disc ps-6 space-y-1">
            <li>פרטי חשבון: שם, כתובת מייל ותפקיד (מורה או תלמיד).</li>
            <li>מידע לימודי: שיעורים, התקדמות ותיאומי שיעורים במערכת.</li>
          </ul>

          <h2 className="text-lg font-semibold text-gray-900">חיבור ל־Google Calendar</h2>
          <p>
            מורה יכול לבחור לחבר את יומן הגוגל שלו. במקרה כזה Studiq מקבלת הרשאה לניהול
            אירועים ביומן בלבד, ומשתמשת בה אך ורק כדי ליצור, לעדכן ולמחוק אירועים של שיעורים
            שנקבעו במערכת, ולשלוח לתלמיד הזמנה לאירוע. איננו קוראים אירועים אחרים ביומן,
            איננו מוכרים את המידע ואיננו משתפים אותו עם צד שלישי.
          </p>
          <p>
            מפתחות הגישה לגוגל נשמרים בשרת בלבד. אפשר לנתק את החיבור בכל עת מעמוד לוח
            הזמנים במערכת, או מהגדרות האבטחה של חשבון הגוגל.
          </p>

          <h2 className="text-lg font-semibold text-gray-900">שיתוף ומחיקה</h2>
          <p>
            המידע משמש רק לתפעול השירות ואינו נמכר. ניתן לבקש מחיקה של החשבון והמידע
            הקשור אליו באמצעות פנייה למנהל המערכת.
          </p>
        </section>

        <hr className="border-gray-200" />

        <section dir="ltr" lang="en" className="space-y-4">
          <h2 className="text-xl font-bold text-gray-900">Privacy Policy (English)</h2>
          <p>
            Studiq stores account details (name, email, role) and learning data (lessons,
            progress and bookings) solely to operate the service.
          </p>
          <p>
            Teachers may optionally connect Google Calendar. Studiq requests only the{" "}
            <code className="text-sm">calendar.events</code> scope and uses it exclusively to
            create, update and delete events for lessons booked in Studiq and to invite the
            student. We do not read other calendar data, and we do not sell or share Google user
            data with third parties. Studiq&apos;s use of information received from Google APIs
            adheres to the{" "}
            <a
              href="https://developers.google.com/terms/api-services-user-data-policy"
              className="text-brand-600 underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              Google API Services User Data Policy
            </a>
            , including the Limited Use requirements.
          </p>
          <p>
            Google tokens are stored server-side only. You can disconnect at any time from the
            Schedule page or from your Google Account security settings. To delete your account
            and its data, contact the Studiq administrator.
          </p>
        </section>

        <div className="text-center">
          <Link href="/login" className="text-sm text-brand-600 hover:underline">
            Studiq →
          </Link>
        </div>
      </article>
    </main>
  );
}
