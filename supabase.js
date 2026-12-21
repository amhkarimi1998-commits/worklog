const SUPABASE_URL = 'https://wmntbxnmeskqmmimirmc.supabase.co';
const SUPABASE_KEY = 'sb_publishable_hYomigeIn2H3boEr54Vq2g_j0IVUNWM';

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

/* ---------- کاربر جاری ---------- */
async function sbCurrentUser() {
  const res = await sb.auth.getUser();
  if (res.error) throw res.error;
  return res.data ? res.data.user : null;
}

/*
 * دریافت تمام ردیف‌های یک جدول از Supabase.
 * Supabase به‌صورت پیش‌فرض تعداد ردیف‌های هر پاسخ را محدود می‌کند؛
 * بنابراین باید با range صفحه‌بندی کنیم تا سوابق قدیمی/جدید جا نمانند.
 */
async function sbGetAllAttendanceRows(userId) {
  const allRows = [];
  const pageSize = 1000;

  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1;
    const res = await sb
      .from('attendance')
      .select('id, user_id, started_at, ended_at')
      .eq('user_id', userId)
      .order('started_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to);

    if (res.error) throw res.error;

    const rows = res.data || [];
    allRows.push(...rows);

    if (rows.length < pageSize) break;
  }

  return allRows;
}

/* ---------- حضور و غیاب ---------- */
async function sbLoadAttendance() {
  const u = await sbCurrentUser();
  if (!u) throw new Error('کاربر وارد سیستم نشده است. لطفاً دوباره وارد شوید.');

  const rows = await sbGetAllAttendanceRows(u.id);
  return rows.map(function (r) {
    return {
      id: r.id,
      in: r.started_at,
      out: r.ended_at || null
    };
  });
}

/*
 * ذخیره تفاضلی حضور و غیاب:
 * - رکوردهای جدید درج می‌شوند.
 * - رکوردهای موجود به‌روزرسانی می‌شوند.
 * - رکوردهایی که از فهرست برنامه حذف شده‌اند، در پایان حذف می‌شوند.
 * نکته مهم: فهرست سوابق موجود ابتدا به‌صورت صفحه‌بندی‌شده و کامل خوانده می‌شود؛
 * در نتیجه رکوردهای خارج از ۱۰۰۰ ردیف اول اشتباهاً رکورد جدید تلقی یا حذف نمی‌شوند.
 */
async function sbSaveAttendance(list) {
  const u = await sbCurrentUser();
  if (!u) throw new Error('کاربر وارد سیستم نشده است. لطفاً دوباره وارد شوید.');

  const safeList = Array.isArray(list) ? list : [];
  const existingRows = await sbGetAllAttendanceRows(u.id);
  const existingIds = new Set(existingRows.map(function (r) {
    return String(r.id);
  }));
  const keptIds = new Set();

  for (const s of safeList) {
    if (!s || !s.in) continue;

    const row = {
      user_id: u.id,
      started_at: s.in,
      ended_at: s.out || null
    };

    const suppliedId = s.id == null ? '' : String(s.id);
    const hasDatabaseId = suppliedId && !suppliedId.startsWith('local-') && existingIds.has(suppliedId);

    if (hasDatabaseId) {
      const updateRes = await sb
        .from('attendance')
        .update({
          started_at: row.started_at,
          ended_at: row.ended_at
        })
        .eq('id', suppliedId)
        .eq('user_id', u.id)
        .select('id')
        .maybeSingle();

      if (updateRes.error) throw updateRes.error;
      if (updateRes.data && updateRes.data.id != null) {
        keptIds.add(String(updateRes.data.id));
      } else {
        // اگر شناسه در فاصله خواندن و ویرایش حذف شده باشد، آن را درج می‌کنیم.
        const insertRes = await sb
          .from('attendance')
          .insert(row)
          .select('id')
          .single();
        if (insertRes.error) throw insertRes.error;
        keptIds.add(String(insertRes.data.id));
      }
      continue;
    }

    // رکورد محلی را با یک ردیف موجود و هنوز استفاده‌نشده تطبیق بده.
    // این کار مانع درج تکراری می‌شود و ردیف‌های تکراری واقعی را هم بی‌دلیل
    // به یک ردیف واحد تبدیل نمی‌کند.
    const matched = existingRows.find(function (r) {
      return !keptIds.has(String(r.id)) &&
        r.started_at === row.started_at &&
        (r.ended_at || null) === row.ended_at;
    });

    if (matched) {
      keptIds.add(String(matched.id));
    } else {
      const insertRes = await sb
        .from('attendance')
        .insert(row)
        .select('id')
        .single();
      if (insertRes.error) throw insertRes.error;
      if (insertRes.data && insertRes.data.id != null) {
        keptIds.add(String(insertRes.data.id));
      }
    }
  }

  // حذف فقط پس از موفقیت همه INSERT/UPDATEها انجام می‌شود.
  const removedIds = Array.from(existingIds).filter(function (id) {
    return !keptIds.has(id);
  });

  // از ارسال فهرست بسیار بزرگ به یک درخواست IN جلوگیری می‌کنیم.
  const deleteBatchSize = 500;
  for (let i = 0; i < removedIds.length; i += deleteBatchSize) {
    const batch = removedIds.slice(i, i + deleteBatchSize);
    const deleteRes = await sb
      .from('attendance')
      .delete()
      .eq('user_id', u.id)
      .in('id', batch);
    if (deleteRes.error) throw deleteRes.error;
  }

  return await sbLoadAttendance();
}

/* ---------- مرخصی ---------- */
async function sbLoadLeaves() {
  const res = await sb
    .from('leaves')
    .select('*')
    .order('created_at', { ascending: true });
  if (res.error) throw res.error;
  return (res.data || []).map(function (r) {
    if (r.kind === 'daily') {
      return {
        id: r.id,
        type: 'daily',
        from: r.from_date,
        to: r.to_date,
        days: r.days,
        hours: r.hours,
        note: r.note || ''
      };
    }
    return {
      id: r.id,
      type: 'hourly',
      date: r.single_date,
      start: r.start_time,
      end: r.end_time,
      hours: r.hours,
      note: r.note || ''
    };
  });
}

async function sbSaveLeaves(list) {
  const u = await sbCurrentUser();
  if (!u) throw new Error('کاربر وارد سیستم نشده است. لطفاً دوباره وارد شوید.');

  const deleteRes = await sb.from('leaves').delete().eq('user_id', u.id);
  if (deleteRes.error) throw deleteRes.error;

  if (list && list.length > 0) {
    const rows = list.map(function (rec) {
      if (rec.type === 'daily') {
        return {
          user_id: u.id,
          kind: 'daily',
          from_date: rec.from,
          to_date: rec.to,
          days: rec.days,
          hours: rec.hours,
          note: rec.note || ''
        };
      }
      return {
        user_id: u.id,
        kind: 'hourly',
        single_date: rec.date,
        start_time: rec.start,
        end_time: rec.end,
        hours: rec.hours,
        note: rec.note || ''
      };
    });
    const insertRes = await sb.from('leaves').insert(rows);
    if (insertRes.error) throw insertRes.error;
  }
}

/* ---------- تعطیلات ---------- */
async function sbLoadHolidays() {
  const res = await sb
    .from('holidays')
    .select('id, holiday_date, title')
    .order('holiday_date', { ascending: true });
  if (res.error) throw res.error;
  return (res.data || []).map(function (r) {
    return {
      id: r.id,
      date: r.holiday_date,
      title: r.title || ''
    };
  });
}

async function sbSaveHolidays(list) {
  const u = await sbCurrentUser();
  if (!u) throw new Error('کاربر وارد سیستم نشده است. لطفاً دوباره وارد شوید.');

  const deleteRes = await sb.from('holidays').delete().eq('user_id', u.id);
  if (deleteRes.error) throw deleteRes.error;

  if (list && list.length > 0) {
    const rows = list.map(function (h) {
      return {
        user_id: u.id,
        holiday_date: h.date,
        title: h.title || ''
      };
    });
    const insertRes = await sb.from('holidays').insert(rows);
    if (insertRes.error) throw insertRes.error;
  }
}

/* ---------- همگام‌سازی ---------- */
async function sbSyncAll() {
  const localAtt = JSON.parse(localStorage.getItem('worklog:attendance') || '[]');
  const remoteAtt = await sbLoadAttendance();

  if (remoteAtt.length === 0 && localAtt.length > 0) {
    await sbSaveAttendance(localAtt);
    const fresh = await sbLoadAttendance();
    localStorage.setItem('worklog:attendance', JSON.stringify(fresh));
  } else {
    localStorage.setItem('worklog:attendance', JSON.stringify(remoteAtt));
  }

  const localLv = JSON.parse(localStorage.getItem('worklog:leave') || '[]');
  const remoteLv = await sbLoadLeaves();
  if (remoteLv.length === 0 && localLv.length > 0) {
    await sbSaveLeaves(localLv);
    const fresh = await sbLoadLeaves();
    localStorage.setItem('worklog:leave', JSON.stringify(fresh));
  } else {
    localStorage.setItem('worklog:leave', JSON.stringify(remoteLv));
  }

  const localHo = JSON.parse(localStorage.getItem('worklog:holidays') || '[]');
  const remoteHo = await sbLoadHolidays();
  if (remoteHo.length === 0 && localHo.length > 0) {
    await sbSaveHolidays(localHo);
    const fresh = await sbLoadHolidays();
    localStorage.setItem('worklog:holidays', JSON.stringify(fresh));
  } else {
    localStorage.setItem('worklog:holidays', JSON.stringify(remoteHo));
  }
}
