import React, { useState, useEffect, useRef } from 'react';
import { supabase, verifyOfficerPassword, fetchAllRows } from '../lib/supabase';
import { escapeLike } from '../lib/querySanitize';
import { cacheGet, cacheSet } from '../lib/offlineCache';
import { SkeletonTable } from './Skeleton';
import { ChevronRight, Search, Map as MapIcon, MapPin, Home, Users, User, ArrowLeft, Loader2, Printer, FileSpreadsheet, Pencil, Trash2, Check, X, Download, Layers, Replace } from 'lucide-react';
import EmptyState from './EmptyState';
import TpsScrollWrapper from './layout/TpsScrollWrapper';
import BulkColumnEditModal, { canUserBulkEdit } from './BulkColumnEditModal';
import BulkLocationDeleteModal, { canUserBulkDelete } from './BulkLocationDeleteModal';
import { exportHouseholdExcel, printHouseholdPdf, exportAllExcel } from '../lib/householdPrint';
import { buildExportFilename } from '../lib/exportFilename';

// Convert Myanmar digits (၀-၉) to Arabic digits (0-9) for parsing.
const myanmarToArabicDigits = (text) => {
  if (!text) return text;
  return String(text).replace(/[၀-၉]/g, ch => String('၀၁၂၃၄၅၆၇၈၉'.indexOf(ch)));
};

// Convert Arabic digits (0-9) to Myanmar digits (၀-၉).
const arabicToMyanmarDigits = (text) => {
  if (!text) return text;
  return String(text).replace(/[0-9]/g, ch => '၀၁၂၃၄၅၆၇၈၉'[parseInt(ch, 10)]);
};

// Normalizes and zero-pads dates (e.g. ၃.၆.၁၉၉၇ -> ၀၃.၀၆.၁၉၉၇) in Myanmar numerals
const normalizeDateOfBirth = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text).trim();
  if (s === '') return '';

  // Strip zero-width / NBSP and normalise whitespace
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  s = s.replace(/\s+/g, '');

  // Convert any separator (-, /, space, fullwidth period, ideographic period, Myanmar punctuation, commas) to "."
  s = s.replace(/[-\/．。။၊,]/g, '.');

  // If exactly 3 numeric parts, zero-pad day and month to 2 digits each.
  // Also expand 2-digit years to 4-digit years (e.g., 15 -> 2015, 85 -> 1985)
  const parts = s.split('.');
  if (parts.length === 3 && parts.every(p => /^\d+$/.test(myanmarToArabicDigits(p)))) {
    const [d, m, y] = parts;
    const padArabic = (v) => {
      const arabic = myanmarToArabicDigits(v);
      return arabic.length === 1 ? '0' + arabic : arabic;
    };
    const padArabicYear = (v) => {
      let arabic = myanmarToArabicDigits(v);
      if (arabic.length === 2) {
        const yr = parseInt(arabic, 10);
        arabic = String(yr >= 30 ? 1900 + yr : 2000 + yr);
      }
      return arabic;
    };
    // Format to standard English date first, then map everything to Myanmar digits
    const englishDob = `${padArabic(d)}.${padArabic(m)}.${padArabicYear(y)}`;
    return arabicToMyanmarDigits(englishDob);
  }

  return arabicToMyanmarDigits(s);
};

// Validate standard date format and real-world existence
const validateDateOfBirth = (text) => {
  if (text === null || text === undefined) return 'မွေးသက္ကရာဇ် ဖြည့်စွက်ရန် လိုအပ်ပါသည် (Date of Birth is required, format: dd.mm.yyyy)';
  const raw = String(text).trim();
  if (raw === '' || raw === '-') return 'မွေးသက္ကရာဇ် ဖြည့်စွက်ရန် လိုအပ်ပါသည် (Date of Birth is required, format: dd.mm.yyyy)';

  // Convert Myanmar digits to Arabic digits so that the English regex match works!
  const s = myanmarToArabicDigits(raw);

  // Must match dd.mm.yyyy exactly (after normalisation)
  const match = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!match) {
    return `မွေးသက္ကရာဇ် "${text}" ပုံစံမမှန်ပါ။ စံပုံစံ - dd.mm.yyyy ဖြစ်ရမည် ဥပမာ - ၁၅.၀၆.၁၉၈၅ (Date of Birth "${text}" is incomplete or wrong format. Required: dd.mm.yyyy)`;
  }

  const day   = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const year  = parseInt(match[3], 10);
  const currentYear = new Date().getFullYear();

  if (month < 1 || month > 12) return `မွေးသက္ကရာဇ် "${text}" တွင် လအမှားဖြစ်နေသည် (Month must be 01-12)`;
  if (day   < 1 || day   > 31) return `မွေးသက္ကရာဇ် "${text}" တွင် ရက်အမှားဖြစ်နေသည် (Day must be 01-31)`;
  if (year  < 1900 || year > currentYear) {
    return `မွေးသက္ကရာဇ် "${text}" တွင် ခုနှစ်အမှားဖြစ်နေသည် (Year must be 1900-${currentYear})`;
  }

  // Check calendar dates
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    const daysInMonth = new Date(year, month, 0).getDate();
    const mmMonthNames = ['ဇန်နဝါရီ','ဖေဖော်ဝါရီ','မတ်','ဧပြီ','မေ','ဇွန်','ဇူလိုင်','သြဂုတ်','စက်တင်ဘာ','အောက်တိုဘာ','နိုဝင်ဘာ','ဒီဇင်ဘာ'];
    const enMonthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    const mmDay = String(day).replace(/[0-9]/g, ch => '၀၁၂၃၄၅၆၇၈၉'[parseInt(ch, 10)]);
    const mmMax = String(daysInMonth).replace(/[0-9]/g, ch => '၀၁၂၃၄၅၆၇၈၉'[parseInt(ch, 10)]);
    return `မွေးသက္ကရာဇ် "${text}" — ${mmMonthNames[month-1]}လတွင် ${mmDay} ရက်မရှိပါ၊ ထိုလတွင် ${mmMax} ရက်သာ ရှိပါသည် (${enMonthNames[month-1]} only has ${daysInMonth} days, not ${day})`;
  }

  return null;
};

const Reports = ({ user }) => {
  const districtFilter = (user?.access_level !== 'central' && user?.allowed_districts?.length > 0)
    ? user.allowed_districts : null;
  const townshipFilter = ((user?.access_level === 'township' || user?.access_level === 'sub_township') && user?.allowed_townships?.length > 0)
    ? user.allowed_townships : null;
  const [level, setLevel] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');

  const [path, setPath] = useState({
    district: null,
    township: null,
    locationType: null, // 'ward' | 'group' | null
    ward: null,
    group: null,
    village: null,
    wardVillageGroup: null,
    headName: null,
    householdNo: null
  });

  const [dataList, setDataList] = useState([]); // Stores items for Levels 1 to 5
  const [familyMembers, setFamilyMembers] = useState([]); // Stores items for Level 6
  const [navigatingId, setNavigatingId] = useState(null); // Step-by-step delay tracker
  const [goingBack, setGoingBack] = useState(false);
  const suppressAutoNavRef = useRef(false);

  const handleNavigateStep = (newLevel, payload, itemId) => {
    if (navigatingId || goingBack) return; // prevent multiple clicks while waiting
    setNavigatingId(itemId);
    setTimeout(() => {
      handleNavigate(newLevel, payload);
      setNavigatingId(null);
    }, 1000);
  };

  const handleGoBackStep = () => {
    if (goingBack || navigatingId) return;
    setGoingBack(true);
    setTimeout(() => {
      goBack();
      setGoingBack(false);
    }, 500);
  };

  const handleJumpStep = (targetLevel) => {
    if (goingBack || navigatingId) return;
    setGoingBack(true);
    setTimeout(() => {
      jumpToLevel(targetLevel);
      setGoingBack(false);
    }, 500);
  };

  // Export All JSON state
  const [exportingJson, setExportingJson] = useState(false);

  // Export All Excel state
  const [exportingExcel, setExportingExcel] = useState(false);

  // Edit / delete state with Audit Reason & PIN Code tracking
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [showEditReasonModal, setShowEditReasonModal] = useState(false);
  const [editReason, setEditReason] = useState('');
  const [editPin, setEditPin] = useState('');
  const [editPinError, setEditPinError] = useState('');

  const [saving, setSaving] = useState(false);
  const [deleteConfirmMember, setDeleteConfirmMember] = useState(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deletePin, setDeletePin] = useState('');
  const [deletePinError, setDeletePinError] = useState('');
  const [deleting, setDeleting] = useState(false);

  // Bulk Find & Replace modal state (authorized non-viewer roles only)
  const canBulkEdit = canUserBulkEdit(user);
  const canBulkDelete = canUserBulkDelete(user);
  const [showBulkEditModal, setShowBulkEditModal] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [bulkNotice, setBulkNotice] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Auto-dismiss bulk edit success notice after 8 seconds
  useEffect(() => {
    if (!bulkNotice) return;
    const timer = setTimeout(() => setBulkNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [bulkNotice]);

  // Trigger data fetching whenever level, path, or refreshTick changes
  useEffect(() => {
    fetchData();
  }, [level, path.district, path.township, path.locationType, path.ward, path.group, path.village, path.wardVillageGroup, path.householdNo, refreshTick]);

  // Real-time subscription for level 6 (family members)
  useEffect(() => {
    if (level !== 6 || !path.householdNo) return;

    const relationshipOrder = { 'ဦးစီး': 1, 'ဇနီး': 2, 'ခင်ပွန်း': 2, 'သား': 3, 'သမီး': 3 };
    const resort = (arr) => [...arr].sort((a, b) =>
      (relationshipOrder[a.household_relationship] || 99) - (relationshipOrder[b.household_relationship] || 99)
    );
    const matchesCurrentHousehold = (row) => {
      if (!row) return false;
      if (path.district && row.district !== path.district) return false;
      if (path.township && row.township !== path.township) return false;
      if (path.wardVillageGroup && row.ward_village_group !== path.wardVillageGroup) return false;
      return true;
    };

    const channel = supabase
      .channel(`household-${path.householdNo}-${path.wardVillageGroup || ''}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'households',
        filter: `household_no=eq.${path.householdNo}`,
      }, (payload) => {
        if (payload.eventType === 'INSERT') {
          if (!matchesCurrentHousehold(payload.new)) return;
          setFamilyMembers(prev => resort([...prev, payload.new]));
        } else if (payload.eventType === 'UPDATE') {
          if (!matchesCurrentHousehold(payload.new)) {
            setFamilyMembers(prev => prev.filter(m => m.id !== payload.new.id));
            return;
          }
          setFamilyMembers(prev => resort(prev.map(m => m.id === payload.new.id ? payload.new : m)));
        } else if (payload.eventType === 'DELETE') {
          setFamilyMembers(prev => prev.filter(m => m.id !== payload.old.id));
        }
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [level, path.district, path.township, path.wardVillageGroup, path.householdNo]);

  const fetchData = async () => {
    setError(null);
    setSearch('');

    // Cache key isolated per user + navigation state (v7 includes wardVillageGroup)
    const cacheKey = `reports_v7_${user?.id || 'anon'}_l${level}_${path.district||''}_${path.township||''}_${path.locationType||''}_${path.ward||''}_${path.group||''}_${path.village||''}_${path.wardVillageGroup||''}_${path.householdNo||''}`;

    // Serve cached data immediately (stale-while-revalidate)
    const cached = await cacheGet(cacheKey);
    if (cached) {
      if (level === 6) setFamilyMembers(cached);
      else setDataList(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }

    try {
      if (level === 1) {
        // Districts
        const { data, error } = await supabase.rpc('report_districts');
        if (error) throw error;
        let list = (data || []).map(d => ({ id: d.district, name: d.district }));
        if (districtFilter) list = list.filter(d => districtFilter.includes(d.id));
        setDataList(list);
        cacheSet(cacheKey, list);
        // Auto-navigate once on initial entry if district user has only one district (never on Back/breadcrumb)
        if (!suppressAutoNavRef.current && districtFilter?.length === 1 && list.length === 1) {
          handleNavigate(2, { district: list[0].name });
        }
      } 
      else if (level === 2) {
        // Townships
        const { data, error } = await supabase.rpc('report_townships', { p_district: path.district });
        if (error) throw error;
        let list = (data || []).map(d => ({ id: d.township, name: d.township }));
        if (townshipFilter) list = list.filter(t => townshipFilter.includes(t.id));
        setDataList(list);
        cacheSet(cacheKey, list);
        if (!suppressAutoNavRef.current && townshipFilter?.length === 1 && list.length === 1) {
          handleNavigate(3, { township: list[0].name });
        }
      }
      else if (level === 3) {
        // After Township, show BOTH Wards AND Groups as separate options
        // Fetch wards
        const { data: wardsData, error: wardsError } = await supabase.rpc('report_wards', { p_township: path.township });
        if (wardsError) throw wardsError;
        
        // Fetch groups
        const { data: groupsData, error: groupsError } = await supabase.rpc('report_groups_by_township', { p_township: path.township });
        if (groupsError) throw groupsError;
        
        // Combine into location type options
        const list = [
          ...(wardsData || []).map(d => ({ id: `ward:${d.ward}`, name: d.ward, locationType: 'ward' })),
          ...(groupsData || []).map(d => ({ id: `group:${d.group_name}`, name: d.group_name, locationType: 'group' }))
        ];
        setDataList(list);
        cacheSet(cacheKey, list);
      }
      else if (level === 4) {
        // If user selected a Ward: show household heads directly
        if (path.locationType === 'ward') {
          const data = await fetchAllRows(() => {
            let query = supabase
              .from('households')
              .select('id, name, household_no, ward_village_group, gender, occupation, date_of_birth')
              .ilike('ward_village_group', '%' + escapeLike(path.ward.trim()) + '%')
              .ilike('household_relationship', '%ဦးစီး%')
              .order('id', { ascending: true });

            if (path.district) query = query.eq('district', path.district);
            if (path.township) query = query.eq('township', path.township);
            return query;
          });
          setDataList(data);
          cacheSet(cacheKey, data);
        }
        // If user selected a Group: show villages belonging strictly to this group
        else if (path.locationType === 'group') {
          const data = await fetchAllRows(() => {
            let query = supabase
              .from('households')
              .select('ward_village_group')
              .ilike('ward_village_group', '%' + escapeLike(path.group.trim()) + '%')
              .order('id', { ascending: true });

            if (path.district) query = query.eq('district', path.district);
            if (path.township) query = query.eq('township', path.township);
            return query;
          });

          const villageSet = new Set();
          const cleanGroup = path.group.trim();

          data.forEach(row => {
            if (!row.ward_village_group) return;
            const parts = row.ward_village_group.split(/[,၊]/).map(p => p.trim()).filter(Boolean);
            parts.forEach(part => {
              if (part !== cleanGroup && !part.includes('အုပ်စု')) {
                villageSet.add(part);
              }
            });
          });

          let villageList = Array.from(villageSet);
          if (villageList.length === 0) {
            const { data: rpcData } = await supabase.rpc('report_village_only', { p_group: cleanGroup });
            villageList = (rpcData || []).map(d => d.village).filter(Boolean);
          }

          const list = villageList.map(v => ({ id: v, name: v }));
          setDataList(list);
          cacheSet(cacheKey, list);
        }
      }
      else if (level === 5 && path.locationType === 'group' && path.village) {
        // Only reachable if locationType is 'group' and village is selected
        const data = await fetchAllRows(() => {
          let query = supabase
            .from('households')
            .select('id, name, household_no, ward_village_group, gender, occupation, date_of_birth')
            .ilike('ward_village_group', '%' + escapeLike(path.village.trim()) + '%')
            .ilike('household_relationship', '%ဦးစီး%')
            .order('id', { ascending: true });

          if (path.district) query = query.eq('district', path.district);
          if (path.township) query = query.eq('township', path.township);
          if (path.group) query = query.ilike('ward_village_group', '%' + escapeLike(path.group.trim()) + '%');
          return query;
        });

        setDataList(data);
        cacheSet(cacheKey, data);
      }
      else if (level === 6) {
        // Family members
        let query = supabase
          .from('households')
          .select('*')
          .eq('household_no', path.householdNo);

        if (path.district) query = query.eq('district', path.district);
        if (path.township) query = query.eq('township', path.township);
        if (path.wardVillageGroup) {
          query = query.eq('ward_village_group', path.wardVillageGroup);
        } else if (path.locationType === 'ward' && path.ward) {
          query = query.ilike('ward_village_group', '%' + escapeLike(path.ward.trim()) + '%');
        } else if (path.locationType === 'group') {
          if (path.group) query = query.ilike('ward_village_group', '%' + escapeLike(path.group.trim()) + '%');
          if (path.village) query = query.ilike('ward_village_group', '%' + escapeLike(path.village.trim()) + '%');
        }

        const { data, error } = await query;
        if (error) throw error;
        
        const relationshipOrder = { 'ဦးစီး': 1, 'ဇနီး': 2, 'ခင်ပွန်း': 2, 'သား': 3, 'သမီး': 3 };
        const sortedData = [...(data || [])].sort((a, b) => {
          const orderA = relationshipOrder[a.household_relationship] || 99;
          const orderB = relationshipOrder[b.household_relationship] || 99;
          return orderA - orderB;
        });
        setFamilyMembers(sortedData);
        cacheSet(cacheKey, sortedData);
      }
    } catch (err) {
      console.error(err);
      if (!cached) setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleNavigate = (newLevel, payload) => {
    suppressAutoNavRef.current = false;
    setPath(prev => {
      const newPath = { ...prev, ...payload };
      
      // Strict hierarchy reset rules:
      // When changing district: reset everything below
      if (newLevel <= 2) {
        newPath.township = null;
        newPath.locationType = null;
        newPath.ward = null;
        newPath.group = null;
        newPath.village = null;
        newPath.householdNo = null;
        newPath.headName = null;
      }
      
      // When changing township: reset location selection and everything below
      if (newLevel <= 3) {
        newPath.locationType = null;
        newPath.ward = null;
        newPath.group = null;
        newPath.village = null;
        newPath.householdNo = null;
        newPath.headName = null;
      }
      
      // When selecting ward vs group (mutually exclusive):
      // Clear the other location type completely
      if (newLevel <= 4) {
        if (newPath.locationType === 'ward') {
          // Ward selected: clear all group/village related fields
          newPath.group = null;
          newPath.village = null;
        } else if (newPath.locationType === 'group') {
          // Group selected: clear ward
          newPath.ward = null;
        }
        newPath.householdNo = null;
        newPath.headName = null;
      }
      
      // When changing village (only applies to group path): reset household
      if (newLevel <= 5 && newPath.locationType === 'group') {
        newPath.wardVillageGroup = null;
        newPath.householdNo = null;
        newPath.headName = null;
      }
      
      // When navigating BACK from level 6 (family members): reset household
      if (newLevel < 6) {
        newPath.wardVillageGroup = null;
        newPath.householdNo = null;
        newPath.headName = null;
      }
      
      return newPath;
    });
    setLevel(newLevel);
  };

  const jumpToLevel = (targetLevel) => {
    if (targetLevel >= level) return;
    suppressAutoNavRef.current = true;
    const newPath = { ...path };
    
    // Reset states based on target level
    if (targetLevel < 6) { newPath.wardVillageGroup = null; newPath.householdNo = null; newPath.headName = null; }
    if (targetLevel < 5 && newPath.locationType === 'group') newPath.village = null;
    if (targetLevel < 4) {
      // Jumping back to township level or above: clear location selection entirely
      // This allows user to choose different path (ward vs group)
      newPath.locationType = null;
      newPath.ward = null;
      newPath.group = null;
      newPath.village = null;
      newPath.householdNo = null;
      newPath.headName = null;
    }
    if (targetLevel < 3) newPath.township = null;
    if (targetLevel < 2) newPath.district = null;
    
    setPath(newPath);
    setLevel(targetLevel);
  };

  const goBack = () => {
    if (level > 1) {
      if (level === 6 && path.locationType === 'ward') {
        jumpToLevel(4);
      } else {
        jumpToLevel(level - 1);
      }
    }
  };

  // ── JSON EXPORT helpers ───────────────────────────────────────────────────────────
  const downloadJson = (data, filename) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const buildNestedHousehold = (householdNo, members) => {
    const first = members[0] || {};
    return {
      household_id: householdNo,
      location: {
        house_no: first.house_no || '',
        ward_village: first.ward_village_group || '',
        township: first.township || '',
        district: first.district || '',
      },
      members: members.map(m => ({
        name: m.name || '',
        dob: m.date_of_birth || '',
        gender: m.gender || '',
        relationship: m.household_relationship || '',
        fathers_name: m.fathers_name || '',
        mothers_name: m.mothers_name || '',
        occupation: m.occupation || '',
        nationality: m.nationality || '',
        religious: m.religious || '',
        resident_status: m.resident_status || '',
        previous_id_no: m.previous_id_no || '',
        taang_land_id_no: m.taang_land_id_no || '',
        submission_date: m.submission_date || (m.created_at ? m.created_at.split('T')[0] : ''),
      }))
    };
  };

  const exportHouseholdJson = () => {
    if (!familyMembers.length) return;
    const nested = buildNestedHousehold(path.householdNo, familyMembers);
    const first = familyMembers[0] || {};
    const head = familyMembers.find(m => m.household_relationship === 'ဦးစီး') || first;
    downloadJson(nested, buildExportFilename({
      type: 'household',
      district: first.district,
      township: first.township,
      ward: first.ward_village_group,
      householdNo: path.householdNo,
      headName: head.name,
      ext: 'json',
    }));
  };

  const buildScopedExportQuery = () => {
    let query = supabase
      .from('households')
      .select('*')
      .order('household_no', { ascending: true })
      .order('id', { ascending: true });

    if (path.district) query = query.eq('district', path.district);
    else if (districtFilter) query = query.in('district', districtFilter);
    if (path.township) query = query.eq('township', path.township);
    else if (townshipFilter) query = query.in('township', townshipFilter);
    if (path.locationType === 'ward' && path.ward) {
      query = query.ilike('ward_village_group', '%' + escapeLike(path.ward.trim()) + '%');
    } else if (path.locationType === 'group') {
      if (path.village) {
        query = query.ilike('ward_village_group', '%' + escapeLike(path.village.trim()) + '%');
      } else if (path.group) {
        query = query.ilike('ward_village_group', '%' + escapeLike(path.group.trim()) + '%');
      }
    }
    return query;
  };

  const exportAllJson = async () => {
    setExportingJson(true);
    try {
      const data = await fetchAllRows(buildScopedExportQuery);

      const householdsMap = new Map();
      const order = [];
      for (const row of data) {
        const hn = row.household_no || 'UNKNOWN';
        const key = `${row.district || ''}\u0001${row.township || ''}\u0001${row.ward_village_group || ''}\u0001${hn}`;
        if (!householdsMap.has(key)) {
          householdsMap.set(key, { hn, rows: [] });
          order.push(key);
        }
        householdsMap.get(key).rows.push(row);
      }
      const nested = order.map(key => {
        const entry = householdsMap.get(key);
        return buildNestedHousehold(entry.hn, entry.rows);
      });

      const sanitize = (str) => String(str || '').trim().replace(/[\/\\:*?"<>|]/g, '').replace(/\s+/g, '_') || null;
      const today = new Date().toISOString().split('T')[0];
      const parts = [
        sanitize(path.district),
        sanitize(path.township),
        sanitize(path.ward || path.group || path.village),
      ].filter(Boolean);
      const prefix = parts.length ? parts.join('_') : 'TPS_FullExport';
      downloadJson(nested, `${prefix}_${today}.json`);
    } catch (err) {
      alert('Export failed: ' + err.message);
    } finally {
      setExportingJson(false);
    }
  };

  const exportAllExcelData = async () => {
    setExportingExcel(true);
    try {
      const data = await fetchAllRows(buildScopedExportQuery);

      await exportAllExcel(data, {
        district: path.district,
        township: path.township,
        ward: path.ward,
        group: path.group,
        village: path.village
      });
    } catch (err) {
      alert('Excel export failed: ' + err.message);
    } finally {
      setExportingExcel(false);
    }
  };

  // ── EDIT handlers ──────────────────────────────────────────────────────────
  const startEdit = (member) => {
    setEditingId(member.id);
    setEditForm({ ...member });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditForm({});
    setShowEditReasonModal(false);
    setEditReason('');
    setEditPin('');
    setEditPinError('');
  };

  const initiateSaveEdit = () => {
    const { id, created_at, ...fields } = editForm;
    if (fields.date_of_birth) {
      fields.date_of_birth = normalizeDateOfBirth(fields.date_of_birth);
      const dobError = validateDateOfBirth(fields.date_of_birth);
      if (dobError) {
        alert(dobError);
        return;
      }
    }
    setEditPin('');
    setEditPinError('');
    setShowEditReasonModal(true);
  };

  const executeSaveEdit = async () => {
    if (!editReason.trim()) {
      alert('Please enter a reason for editing.');
      return;
    }
    setSaving(true);
    setEditPinError('');
    try {
      // Verify officer PIN in isolated ephemeral client (preserves active 2FA session)
      const userEmail = user?.email || (user?.profile?.username ? `${user.profile.username}@tps.idtl` : (user?.username ? (user.username.includes('@') ? user.username : `${user.username}@tps.idtl`) : ''));
      const { error: authErr } = await verifyOfficerPassword(userEmail, editPin.trim());
      if (authErr) {
        setEditPinError(authErr.message || 'လျှို့ဝှက်နံပါတ် မှားယွင်းနေပါသည်။ (Incorrect PIN / password).');
        setSaving(false);
        return;
      }
      const { id, created_at, updated_at, ...fields } = editForm;
      if (fields.date_of_birth) {
        fields.date_of_birth = normalizeDateOfBirth(fields.date_of_birth);
      }

      // 1. Perform database update first so audit logs only record committed changes
      const { error } = await supabase
        .from('households')
        .update(fields)
        .eq('id', editingId);

      if (error) throw error;

      // 2. Log UI reason/field metadata after update succeeds (DB trigger also logs DB_UPDATE_MEMBER)
      try {
        await supabase.from('audit_logs').insert([{
          user_id: user?.id || null,
          action: 'UPDATE_MEMBER',
          table_name: 'households',
          details: {
            record_id: editingId,
            member_name: editForm.name,
            household_no: editForm.household_no,
            reason: editReason.trim(),
            updated_fields: fields,
            performed_by: user?.username || user?.email || 'Officer',
            timestamp: new Date().toISOString()
          }
        }]);
      } catch (auditErr) {
        console.warn('Audit logging error:', auditErr);
      }
      setFamilyMembers(prev =>
        prev.map(m => m.id === editingId ? { ...m, ...fields } : m)
      );
      setEditingId(null);
      setEditForm({});
      setShowEditReasonModal(false);
      setEditReason('');
      setEditPin('');
      setEditPinError('');
    } catch (err) {
      alert('Save failed: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // ── DELETE handlers ─────────────────────────────────────────────────────────
  const confirmDelete = (member) => {
    setDeleteConfirmMember(member);
    setDeleteReason('');
    setDeletePin('');
    setDeletePinError('');
  };

  const cancelDelete = () => {
    setDeleteConfirmMember(null);
    setDeleteReason('');
    setDeletePin('');
    setDeletePinError('');
  };

  const doDelete = async () => {
    if (!deleteConfirmMember) return;
    if (!deleteReason.trim()) {
      alert('Please enter a reason for deletion.');
      return;
    }
    setDeleting(true);
    setDeletePinError('');
    try {
      // Verify officer PIN in isolated ephemeral client (preserves active 2FA session)
      const userEmail = user?.email || (user?.profile?.username ? `${user.profile.username}@tps.idtl` : (user?.username ? (user.username.includes('@') ? user.username : `${user.username}@tps.idtl`) : ''));
      const { error: authErr } = await verifyOfficerPassword(userEmail, deletePin.trim());
      if (authErr) {
        setDeletePinError(authErr.message || 'လျှို့ဝှက်နံပါတ် မှားယွင်းနေပါသည်။ (Incorrect PIN / password).');
        setDeleting(false);
        return;
      }
      const member = deleteConfirmMember;

      // 1. Perform database deletion first so audit logs only record committed deletions
      const { error } = await supabase
        .from('households')
        .delete()
        .eq('id', member.id);

      if (error) throw error;

      // 2. Log UI deletion reason after delete succeeds (DB trigger also logs DB_DELETE_MEMBER)
      try {
        await supabase.from('audit_logs').insert([{
          user_id: user?.id || null,
          action: 'DELETE_MEMBER',
          table_name: 'households',
          details: {
            record_id: member.id,
            member_name: member.name,
            household_no: member.household_no,
            reason: deleteReason.trim(),
            performed_by: user?.username || user?.email || 'Officer',
            timestamp: new Date().toISOString()
          }
        }]);
      } catch (auditErr) {
        console.warn('Audit logging error:', auditErr);
      }
      setFamilyMembers(prev => prev.filter(m => m.id !== member.id));
      setDeleteConfirmMember(null);
      setDeleteReason('');
      setDeletePin('');
      setDeletePinError('');
    } catch (err) {
      alert('Delete failed: ' + err.message);
    } finally {
      setDeleting(false);
    }
  };

  const handleBulkEditSuccess = (result) => {
    if (result?.column === 'ward_village_group' && result.oldValue && result.oldValue !== '__BLANK__') {
      const nextVal = result.newValue || '';
      const isMultiToken = /[,၊]/.test(nextVal);
      const pathContainsOld =
        path.ward === result.oldValue ||
        path.group === result.oldValue ||
        path.village === result.oldValue;
      const wvgContainsOld =
        Boolean(path.wardVillageGroup) &&
        path.wardVillageGroup
          .split(/[,၊]/)
          .map((p) => p.trim())
          .includes(result.oldValue);

      if ((pathContainsOld && isMultiToken) || wvgContainsOld) {
        setPath((prev) => ({
          ...prev,
          locationType: null,
          ward: null,
          group: null,
          village: null,
          wardVillageGroup: null,
          headName: null,
          householdNo: null,
        }));
        if (path.district && path.township) {
          setLevel(3);
        }
      } else if (pathContainsOld) {
        setPath((prev) => ({
          ...prev,
          ward: prev.ward === result.oldValue ? nextVal : prev.ward,
          group: prev.group === result.oldValue ? nextVal : prev.group,
          village: prev.village === result.oldValue ? nextVal : prev.village,
        }));
      }
    }

    const rows = Number(result?.affectedRows ?? 0).toLocaleString();
    const hhs = Number(result?.affectedHouseholds ?? 0).toLocaleString();
    setBulkNotice({
      message: `Bulk update complete: ${rows} record${result?.affectedRows === 1 ? '' : 's'} across ${hhs} household${result?.affectedHouseholds === 1 ? '' : 's'} updated.`,
      detail: `${result?.oldValue === '__BLANK__' ? '(Blank / Empty)' : result?.oldValue} → ${result?.newValue ?? '(Blank / NULL)'}`,
    });
    setRefreshTick((n) => n + 1);
  };

  const handleBulkDeleteSuccess = (result) => {
    const deletedName = result?.locationName || '';
    const deletedTouchesPath =
      deletedName &&
      (path.ward === deletedName ||
        path.group === deletedName ||
        path.village === deletedName ||
        (path.wardVillageGroup &&
          path.wardVillageGroup
            .split(/[,၊]/)
            .map((p) => p.trim())
            .includes(deletedName)));

    if (deletedTouchesPath) {
      setPath((prev) => ({
        ...prev,
        locationType: null,
        ward: null,
        group: null,
        village: null,
        wardVillageGroup: null,
        headName: null,
        householdNo: null,
      }));
      if (path.district && path.township) {
        setLevel(3);
      }
    }

    const rows = Number(result?.affectedRows ?? 0).toLocaleString();
    const hhs = Number(result?.affectedHouseholds ?? 0).toLocaleString();
    setBulkNotice({
      message: `Bulk delete complete: ${rows} record${result?.affectedRows === 1 ? '' : 's'} across ${hhs} household${result?.affectedHouseholds === 1 ? '' : 's'} deleted.`,
      detail: `${result?.township || ''}${result?.locationName ? ` › ${result.locationName}` : ''}`,
    });
    setRefreshTick((n) => n + 1);
  };

  const filteredData = dataList.filter(item => {
    const matches = item.name?.toLowerCase().includes(search.toLowerCase()) || 
                    item.household_no?.toLowerCase().includes(search.toLowerCase());
    return matches;
  });
  
  const thStyle = {
    padding: '12px 16px',
    textAlign: 'left',
    fontSize: '10px',
    fontWeight: '600',
    color: '#737373',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    borderBottom: '1px solid #E5E7EB',
    backgroundColor: '#FAFAFA',
  };

  const tdStyle = {
    padding: '12px 16px',
    fontSize: '12px',
    color: '#1A1A1A',
    borderBottom: '1px solid #E5E7EB',
  };

  return (
    <div className="flex flex-col gap-8 p-6 sm:p-8 xl:p-10 max-w-7xl xl:max-w-[1440px] mx-auto bg-white">
      
      {/* HEADER & BREADCRUMBS */}
      <div className="mb-5 sm:mb-8">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-4">
          <div>
            <h2 style={{ fontSize: '20px', margin: '0 0 8px 0', color: '#1A1A1A', fontWeight: '500', letterSpacing: '0.02em' }}>
              CENTRAL DATABASE
            </h2>
            <p style={{ margin: 0, color: '#737373', fontSize: '11px', fontWeight: '500', fontFamily: "'Inter', sans-serif", textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Browse and manage household records and family records across regions.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-center gap-2 w-full sm:w-auto">
            {canBulkEdit && (
              <button
                type="button"
                onClick={() => setShowBulkEditModal(true)}
                className="flex items-center justify-center gap-2 hover:bg-[#333333] transition-colors w-full sm:w-auto"
                style={{
                  padding: '8px 16px',
                  height: '34px',
                  backgroundColor: '#1A1A1A',
                  color: '#FFFFFF',
                  fontSize: '11px',
                  fontWeight: '500',
                  border: '1px solid #1A1A1A',
                  borderRadius: '0px',
                  cursor: 'pointer',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  boxSizing: 'border-box'
                }}
              >
                <Replace size={12} />
                Bulk Edit Column
              </button>
            )}
            {canBulkDelete && (
              <button
                type="button"
                onClick={() => setShowBulkDeleteModal(true)}
                className="flex items-center justify-center gap-2 hover:bg-red-700 hover:text-white transition-colors w-full sm:w-auto"
                style={{
                  padding: '8px 16px',
                  height: '34px',
                  backgroundColor: '#FFFFFF',
                  color: '#B91C1C',
                  fontSize: '11px',
                  fontWeight: '500',
                  border: '1px solid #B91C1C',
                  borderRadius: '0px',
                  cursor: 'pointer',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  boxSizing: 'border-box'
                }}
              >
                <Trash2 size={12} />
                Delete Location
              </button>
            )}
            <button
              type="button"
              onClick={exportAllExcelData}
              disabled={exportingExcel}
              className="flex items-center justify-center gap-2 hover:bg-[#1A1A1A] hover:text-white transition-colors disabled:opacity-50 w-full sm:w-auto"
              style={{
                padding: '8px 16px',
                height: '34px',
                backgroundColor: '#FFFFFF',
                color: '#1A1A1A',
                fontSize: '11px',
                fontWeight: '500',
                border: '1px solid #1A1A1A',
                borderRadius: '0px',
                cursor: exportingExcel ? 'not-allowed' : 'pointer',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                boxSizing: 'border-box'
              }}
            >
              {exportingExcel ? <Loader2 size={12} className="animate-spin" /> : <FileSpreadsheet size={12} />}
              {exportingExcel ? 'Exporting...' : 'Export All Excel'}
            </button>
            <button
              type="button"
              onClick={exportAllJson}
              disabled={exportingJson}
              className="flex items-center justify-center gap-2 hover:bg-[#1A1A1A] hover:text-white transition-colors disabled:opacity-50 w-full sm:w-auto"
              style={{
                padding: '8px 16px',
                height: '34px',
                backgroundColor: '#FFFFFF',
                color: '#1A1A1A',
                fontSize: '11px',
                fontWeight: '500',
                border: '1px solid #1A1A1A',
                borderRadius: '0px',
                cursor: exportingJson ? 'not-allowed' : 'pointer',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                boxSizing: 'border-box'
              }}
            >
              {exportingJson ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
              {exportingJson ? 'Exporting...' : 'Export All JSON'}
            </button>
          </div>
        </div>

        {/* Breadcrumb — scrollable horizontally on mobile */}
        <div className="flex items-center gap-1.5 text-xs font-medium text-gray-500 uppercase overflow-x-auto pb-1 scrollbar-none whitespace-nowrap">        
          <button onClick={() => handleJumpStep(1)} disabled={goingBack || !!navigatingId} className={`flex items-center gap-1 hover:text-gray-900 transition-colors disabled:opacity-50 ${level === 1 ? 'text-gray-900 font-bold' : ''}`}>
            <MapIcon size={14} /> Districts
          </button>
          
          {path.district && (
            <>
              <ChevronRight size={14} />
              <button onClick={() => handleJumpStep(2)} disabled={goingBack || !!navigatingId} className={`flex items-center gap-1 hover:text-gray-900 transition-colors disabled:opacity-50 ${level === 2 ? 'text-gray-900 font-bold' : ''}`}>
                <MapPin size={14} /> {path.district}
              </button>
            </>
          )}

          {path.township && (
            <>
              <ChevronRight size={14} />
              <button onClick={() => handleJumpStep(3)} disabled={goingBack || !!navigatingId} className={`flex items-center gap-1 hover:text-gray-900 transition-colors disabled:opacity-50 ${level === 3 ? 'text-gray-900 font-bold' : ''}`}>
                <Home size={14} /> {path.township}
              </button>
            </>
          )}

          {path.locationType && (
            <>
              <ChevronRight size={14} />
              <button onClick={() => handleJumpStep(4)} disabled={goingBack || !!navigatingId} className={`flex items-center gap-1 hover:text-gray-900 transition-colors disabled:opacity-50 ${level === 4 ? 'text-gray-900 font-bold' : ''}`}>
                {path.locationType === 'ward' ? <Home size={14} /> : <Users size={14} />}
                {path.locationType === 'ward' ? path.ward : path.group}
              </button>
            </>
          )}

          {path.village && path.locationType === 'group' && (
            <>
              <ChevronRight size={14} />
              <button onClick={() => handleJumpStep(5)} disabled={goingBack || !!navigatingId} className={`flex items-center gap-1 hover:text-gray-900 transition-colors disabled:opacity-50 ${level === 5 ? 'text-gray-900 font-bold' : ''}`}>
                <Home size={14} /> {path.village}
              </button>
            </>
          )}

          {path.householdNo && (
            <>
              <ChevronRight size={14} />
              <span className="flex items-center gap-1 text-gray-900 font-bold">
                <User size={14} /> {path.headName} ({path.householdNo})
              </span>
            </>
          )}
        </div>
      </div>

      {bulkNotice && (
        <div
          role="status"
          className="flex items-start justify-between gap-3 px-4 py-3 border border-emerald-300 bg-emerald-50 text-emerald-950 text-xs"
          style={{ fontFamily: "Inter, 'Pyidaungsu', sans-serif" }}
        >
          <div className="flex items-start gap-2">
            <Check size={15} className="text-emerald-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">{bulkNotice.message}</div>
              {bulkNotice.detail && <div className="text-[11px] text-emerald-800 mt-0.5">{bulkNotice.detail}</div>}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBulkNotice(null)}
            aria-label="Dismiss notification"
            className="p-0.5 text-emerald-700 hover:text-emerald-950"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {error && (
        <div className="mb-8">
          <EmptyState
            type={!navigator.onLine ? 'offline' : 'error'}
            message={!navigator.onLine ? 'The device is offline. Cached data may be shown.' : 'Could not load records from the database.'}
            detail={error}
            action={{ label: 'Retry', onClick: fetchData }}
          />
        </div>
      )}

      {/* CONTROLS */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 mb-4">
        {level > 1 ? (
          <button
            onClick={handleGoBackStep}
            disabled={goingBack || !!navigatingId}
            className="flex items-center justify-center gap-1.5 hover:bg-[#1A1A1A] hover:text-white transition-colors disabled:opacity-50 w-full sm:w-auto"
            style={{
              padding: '8px 16px',
              height: '34px',
              backgroundColor: '#FFFFFF',
              color: '#1A1A1A',
              fontSize: '11px',
              fontWeight: '500',
              border: '1px solid #1A1A1A',
              borderRadius: '0px',
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              boxSizing: 'border-box'
            }}
          >
            <ArrowLeft size={13} /> Back
          </button>
        ) : <div className="hidden sm:block" />}

        {level <= 5 && (
          <div className="relative w-full sm:w-80">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400">
              <Search size={13} />
            </div>
            <input
              type="text"
              placeholder={`Search ${level === 1 ? 'districts' : level === 2 ? 'townships' : level === 3 ? 'locations' : level === 4 && path.locationType === 'group' ? 'villages' : 'household heads'}...`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{
                height: '34px',
                fontSize: '11px',
                border: '1px solid #E5E7EB',
                borderRadius: '0px',
                backgroundColor: '#FFFFFF',
                paddingLeft: '32px',
                paddingRight: '12px',
                boxSizing: 'border-box'
              }}
              className="w-full focus:outline-none focus:border-gray-900 transition-colors"
            />
          </div>
        )}
      </div>

      {/* MAIN CONTENT AREA */}
      <div className="border border-gray-200 bg-white min-h-[300px]">
        {loading ? (
          <div style={{ padding: '24px' }}>
            <SkeletonTable rows={level === 4 || level === 5 || level === 6 ? 8 : 6} cols={level === 4 || level === 5 || level === 6 ? 5 : 2} />
          </div>
        ) : (
          <>
            {/* LEVELS 1, 2, 3: CARDS GRID */}
            {level <= 3 && (
              <div className="p-3 sm:p-6 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 xl:gap-4 bg-white min-h-[300px]">
                {filteredData.length === 0 ? (
                  <div className="col-span-full">
                    <EmptyState type="no-results" message={search ? `No results for "${search}".` : 'No records available at this level.'} compact />
                  </div>
                ) : (
                  filteredData.map((item, idx) => {
                    const itemId = `${level}-${item.name}`;
                    const isNavigating = navigatingId === itemId;
                    return (
                      <div 
                        key={idx} 
                        onClick={() => {
                          if (navigatingId) return;
                          if (level === 1) handleNavigateStep(2, { district: item.name }, itemId);
                          if (level === 2) handleNavigateStep(3, { township: item.name }, itemId);
                          if (level === 3) {
                            if (item.locationType === 'ward') {
                              handleNavigateStep(4, { locationType: 'ward', ward: item.name }, itemId);
                            } else if (item.locationType === 'group') {
                              handleNavigateStep(4, { locationType: 'group', group: item.name }, itemId);
                            }
                          }
                        }}
                        className={`p-4 transition-all duration-150 flex items-center justify-between group relative overflow-hidden ${isNavigating ? 'bg-white border border-gray-900 shadow-sm' : 'bg-white border border-gray-200 hover:border-gray-900 active:bg-gray-50 cursor-pointer text-gray-900'}`}
                      >
                        <div className="flex items-center gap-3">
                          <div className="text-gray-500 group-hover:text-gray-900 transition-colors">
                            {level === 1 && <MapIcon size={15} />}
                            {level === 2 && <MapPin size={15} />}
                            {level === 3 && item.locationType === 'ward' && <Home size={15} />}
                            {level === 3 && item.locationType === 'group' && <Layers size={15} />}
                          </div>
                          <span className="font-semibold text-gray-900 text-xs leading-snug">{item.name}</span>
                        </div>
                        <ChevronRight size={13} className="text-gray-300 group-hover:text-gray-900 transition-colors flex-shrink-0" />
                        {isNavigating && (
                          <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-gray-100 overflow-hidden">
                            <div className="h-full bg-gray-900 w-full animate-tps-line" />
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* LEVEL 4: WARD HOUSEHOLD HEADS or GROUP VILLAGES */}
            {level === 4 && (
              path.locationType === 'ward' ? (
                // Ward path: show household heads — always table
                <TpsScrollWrapper>
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr>
                        <th style={thStyle}>Household Head (ဦးစီး)</th>
                        <th style={thStyle}>Household No.</th>
                        <th style={thStyle}>Gender</th>
                        <th style={thStyle}>Occupation</th>
                        <th style={{ ...thStyle, textAlign: 'right' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredData.length === 0 ? (
                        <tr><td colSpan={5}><EmptyState type="no-results" message={search ? `No household heads match "${search}".` : 'No household heads found in this ward.'} compact /></td></tr>
                      ) : (
                        filteredData.map(head => (
                          <tr key={head.id} className="hover:bg-gray-50 transition-colors">
                            <td style={tdStyle} className="font-medium">{head.name}</td>
                            <td style={{ ...tdStyle, fontFamily: 'var(--font-mono)' }}>{head.household_no}</td>
                            <td style={tdStyle}>{head.gender || '—'}</td>
                            <td style={tdStyle}>{head.occupation || '-'}</td>
                            <td style={{ ...tdStyle, textAlign: 'right' }}>
                              <button
                                onClick={() => {
                                  if (navigatingId) return;
                                  handleNavigateStep(6, { headName: head.name, householdNo: head.household_no, wardVillageGroup: head.ward_village_group || null }, `h-${head.id}`);
                                }}
                                disabled={navigatingId === `h-${head.id}`}
                                className="inline-flex items-center gap-1 hover:bg-[#1A1A1A] hover:text-white transition-colors disabled:opacity-50"
                                style={{
                                  padding: '4px 10px',
                                  height: '26px',
                                  backgroundColor: '#FFFFFF',
                                  color: '#1A1A1A',
                                  fontSize: '10px',
                                  fontWeight: '500',
                                  border: '1px solid #1A1A1A',
                                  borderRadius: '0px',
                                  textTransform: 'uppercase',
                                  letterSpacing: '0.05em',
                                  boxSizing: 'border-box',
                                  cursor: 'pointer'
                                }}
                              >
                                View Family <ChevronRight size={12} />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </TpsScrollWrapper>
              ) : (
                // Group path: show villages as cards
                <div className="p-3 sm:p-6 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 xl:gap-4 bg-white min-h-[300px]">
                  {filteredData.length === 0 ? (
                    <div className="col-span-full">
                      <EmptyState type="no-results" message={search ? `No results for "${search}".` : 'No villages found in this group.'} compact />
                    </div>
                  ) : (
                    filteredData.map((item, idx) => {
                      const itemId = `v-${item.name}`;
                      const isNavigating = navigatingId === itemId;
                      return (
                        <div 
                          key={idx} 
                          onClick={() => {
                            if (navigatingId) return;
                            handleNavigateStep(5, { village: item.name }, itemId);
                          }}
                          className={`p-4 transition-all duration-150 flex items-center justify-between group relative overflow-hidden ${isNavigating ? 'bg-white border border-gray-900 shadow-sm' : 'bg-white border border-gray-200 hover:border-gray-900 active:bg-gray-50 cursor-pointer text-gray-900'}`}
                        >
                          <div className="flex items-center gap-3">
                            <div className="text-gray-500 group-hover:text-gray-900 transition-colors">
                              <Home size={15} className="text-gray-500 group-hover:text-gray-900 transition-colors" />
                            </div>
                            <span className="font-semibold text-gray-900 text-xs leading-snug">{item.name}</span>
                          </div>
                          <ChevronRight size={13} className="text-gray-300 group-hover:text-gray-900 transition-colors flex-shrink-0" />
                          {isNavigating && (
                            <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-gray-100 overflow-hidden">
                              <div className="h-full bg-gray-900 w-full animate-tps-line" />
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )
            )}

            {/* LEVEL 5: VILLAGE HOUSEHOLD HEADS (group path only) */}
            {level === 5 && path.locationType === 'group' && (
              <TpsScrollWrapper>
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr>
                      <th style={thStyle}>Household Head (ဦးစီး)</th>
                      <th style={thStyle}>Household No.</th>
                      <th style={thStyle}>Gender</th>
                      <th style={thStyle}>Occupation</th>
                      <th style={{ ...thStyle, textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredData.length === 0 ? (
                      <tr><td colSpan={5}><EmptyState type="no-results" message={search ? `No household heads match "${search}".` : 'No household heads found in this village.'} compact /></td></tr>
                    ) : (
                      filteredData.map(head => (
                        <tr key={head.id} className="hover:bg-gray-50 transition-colors">
                          <td style={tdStyle} className="font-medium">{head.name}</td>
                          <td style={{ ...tdStyle, fontFamily: 'var(--font-mono)' }}>{head.household_no}</td>
                          <td style={tdStyle}>{head.gender || '—'}</td>
                          <td style={tdStyle}>{head.occupation || '-'}</td>
                          <td style={{ ...tdStyle, textAlign: 'right' }}>
                            <button
                              onClick={() => {
                                if (navigatingId) return;
                                handleNavigateStep(6, { headName: head.name, householdNo: head.household_no, wardVillageGroup: head.ward_village_group || null }, `h5-${head.id}`);
                              }}
                              disabled={navigatingId === `h5-${head.id}`}
                              className="inline-flex items-center gap-1 hover:bg-[#1A1A1A] hover:text-white transition-colors disabled:opacity-50"
                              style={{
                                padding: '4px 10px',
                                height: '26px',
                                backgroundColor: '#FFFFFF',
                                color: '#1A1A1A',
                                fontSize: '10px',
                                fontWeight: '500',
                                border: '1px solid #1A1A1A',
                                borderRadius: '0px',
                                textTransform: 'uppercase',
                                letterSpacing: '0.05em',
                                boxSizing: 'border-box',
                                cursor: 'pointer'
                              }}
                            >
                              View Family <ChevronRight size={12} />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </TpsScrollWrapper>
            )}

            {/* LEVEL 6: FAMILY MEMBERS TABLE (for both ward and group/village paths) */}
            {level === 6 && (
              <div>
                {/* ── EDIT REASON MODAL ── */}
                {showEditReasonModal && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
                    <div className="bg-white border border-gray-200 p-6 w-full max-w-md shadow-xl">
                      <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wide mb-1">Reason for Edit & Password Verification</h4>
                      <p className="text-xs text-gray-600 mb-4">
                        You are modifying record details for <strong>{editForm.name}</strong> ({editForm.household_no}). Please state the reason and enter your account password.
                      </p>
                      <div className="mb-3">
                        <label className="block text-[11px] font-semibold text-gray-700 uppercase tracking-wider mb-1">
                          REASON FOR EDIT <span className="text-red-500">*</span>
                        </label>
                        <textarea
                          rows={3}
                          value={editReason}
                          onChange={(e) => setEditReason(e.target.value)}
                          placeholder="Enter detailed reason for modifying data (e.g. Name spelling correction, NRC update, etc.)"
                          className="w-full p-2 text-xs border border-gray-300 outline-none focus:border-gray-900 font-sans"
                          autoFocus
                        />
                      </div>
                      <div className="mb-4">
                        <label className="block text-[11px] font-semibold text-gray-700 uppercase tracking-wider mb-1">
                          ACCOUNT PASSWORD VERIFICATION <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="password"
                          value={editPin}
                          onChange={(e) => { setEditPin(e.target.value); setEditPinError(''); }}
                          placeholder="Enter your account password / PIN"
                          className="w-full p-2 text-xs border border-gray-300 outline-none focus:border-gray-900 font-sans tracking-wide"
                        />
                        {editPinError && <p className="text-[11px] text-red-600 font-medium mt-1">{editPinError}</p>}
                      </div>
                      <div className="flex gap-3 justify-end">
                        <button
                          type="button"
                          onClick={cancelEdit}
                          disabled={saving}
                          className="px-4 py-2 text-xs border border-gray-300 text-gray-700 font-medium uppercase hover:bg-gray-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={executeSaveEdit}
                          disabled={saving || !editReason.trim() || !editPin.trim()}
                          className="px-4 py-2 text-xs bg-gray-900 text-white font-medium uppercase hover:bg-gray-800 transition-colors flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                          {saving ? 'Saving...' : 'Confirm & Save'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── DELETE REASON MODAL ── */}
                {deleteConfirmMember && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
                    <div className="bg-white border border-gray-200 p-6 w-full max-w-md shadow-xl">
                      <h4 className="text-sm font-bold text-red-600 uppercase tracking-wide mb-1">Reason for Deletion & Password Verification</h4>
                      <p className="text-xs text-gray-600 mb-4">
                        You are about to delete record for <strong>{deleteConfirmMember.name}</strong> ({deleteConfirmMember.household_no}). Please state the reason and enter your account password.
                      </p>
                      <div className="mb-3">
                        <label className="block text-[11px] font-semibold text-gray-700 uppercase tracking-wider mb-1">
                          REASON FOR DELETION <span className="text-red-500">*</span>
                        </label>
                        <textarea
                          rows={3}
                          value={deleteReason}
                          onChange={(e) => setDeleteReason(e.target.value)}
                          placeholder="Enter reason for deletion (e.g. Duplicate record, Incorrect entry, Transferred out, etc.)"
                          className="w-full p-2 text-xs border border-gray-300 outline-none focus:border-red-600 font-sans"
                          autoFocus
                        />
                      </div>
                      <div className="mb-4">
                        <label className="block text-[11px] font-semibold text-gray-700 uppercase tracking-wider mb-1">
                          ACCOUNT PASSWORD VERIFICATION <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="password"
                          value={deletePin}
                          onChange={(e) => { setDeletePin(e.target.value); setDeletePinError(''); }}
                          placeholder="Enter your account password / PIN"
                          className="w-full p-2 text-xs border border-gray-300 outline-none focus:border-red-600 font-sans tracking-wide"
                        />
                        {deletePinError && <p className="text-[11px] text-red-600 font-medium mt-1">{deletePinError}</p>}
                      </div>
                      <div className="flex gap-3 justify-end">
                        <button
                          type="button"
                          onClick={cancelDelete}
                          disabled={deleting}
                          className="px-4 py-2 text-xs border border-gray-300 text-gray-700 font-medium uppercase hover:bg-gray-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={doDelete}
                          disabled={deleting || !deleteReason.trim() || !deletePin.trim()}
                          className="px-4 py-2 text-xs bg-red-600 text-white font-medium uppercase hover:bg-red-700 transition-colors flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {deleting ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                          {deleting ? 'Deleting...' : 'Confirm & Delete'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <div className="px-4 py-3 border-b border-gray-200 bg-gray-50 flex flex-wrap items-center justify-between gap-1">
                  <h3 className="font-semibold text-gray-900 text-xs uppercase tracking-wide">Family Records: {path.householdNo}</h3>
                  <span className="text-[10px] text-gray-400 uppercase font-mono">{familyMembers.length} member{familyMembers.length !== 1 ? 's' : ''}</span>
                </div>

                <TpsScrollWrapper>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px', tableLayout: 'auto' }}>
                    <thead>
                      <tr style={{ backgroundColor: '#FAFAFA' }}>
                        {['No.','Name','Date of Birth','Gender',"Father's Name","Mother's Name",'Relationship','Occupation','Previous ID No.',"Ta'ang Land ID No.",'Nationality','Resident Status','Religious','Submission Date',''].map((h, i) => (
                          <th key={i} style={{ padding: '8px 6px', fontSize: '9.5px', fontWeight: 600, color: '#737373', textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: '1px solid #E5E7EB', whiteSpace: 'nowrap', textAlign: i === 14 ? 'center' : 'left' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {familyMembers.length === 0 ? (
                        <tr><td colSpan={15}><EmptyState type="no-results" title="No Members Found" message="No family members are registered under this household number." compact /></td></tr>
                      ) : (
                        familyMembers.map((member, idx) => {
                          const isEditing = editingId === member.id;
                          const inStyle = { width: '100%', padding: '2px 4px', fontSize: '11px', border: '1px solid #93C5FD', outline: 'none', background: '#EFF6FF', minWidth: '70px' };
                          const cell = (key, extraStyle = {}) => isEditing
                            ? <input value={editForm[key] || ''} onChange={e => setEditForm(f => ({ ...f, [key]: e.target.value }))} style={{ ...inStyle, ...extraStyle }} />
                            : (member[key] || '—');
                          return (
                            <tr key={member.id} style={{ borderBottom: '1px solid #F3F4F6', background: isEditing ? '#F0F9FF' : undefined }}>
                              <td style={{ padding: '7px 6px', color: '#9CA3AF', fontWeight: 600, whiteSpace: 'nowrap' }}>{idx + 1}</td>
                              <td style={{ padding: '7px 6px', fontWeight: isEditing ? 400 : 600, whiteSpace: isEditing ? 'normal' : 'nowrap' }}>
                                {isEditing
                                  ? <input value={editForm.name || ''} onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))} style={{ ...inStyle, minWidth: '100px' }} />
                                  : <>{member.name}{member.household_relationship === 'ဦးစီး' && <span style={{ marginLeft: '4px', border: '1px solid #1A1A1A', padding: '0 3px', fontSize: '8px', fontWeight: 700 }}>HEAD</span>}</>}
                              </td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('date_of_birth')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('gender')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('fathers_name')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('mothers_name')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('household_relationship')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('occupation')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('previous_id_no')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('taang_land_id_no')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('nationality')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('resident_status')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>{cell('religious')}</td>
                              <td style={{ padding: '7px 6px', whiteSpace: isEditing ? 'normal' : 'nowrap' }}>
                                {isEditing
                                  ? <input value={editForm.submission_date || ''} onChange={e => setEditForm(f => ({ ...f, submission_date: e.target.value }))} style={inStyle} />
                                  : (member.submission_date || (member.created_at ? member.created_at.split('T')[0] : '—'))}
                              </td>
                              <td style={{ padding: '7px 6px', whiteSpace: 'nowrap', textAlign: 'center' }}>
                                {isEditing ? (
                                  <div style={{ display: 'flex', gap: '4px', justifyContent: 'center' }}>
                                    <button onClick={initiateSaveEdit} disabled={saving} style={{ padding: '3px 8px', border: '1px solid #1A1A1A', background: '#1A1A1A', color: '#fff', cursor: 'pointer', fontSize: '10px', display: 'flex', alignItems: 'center', gap: '3px' }}>
                                      {saving ? <Loader2 size={9} className="animate-spin" /> : <Check size={9} />} Save
                                    </button>
                                    <button onClick={cancelEdit} style={{ padding: '3px 8px', border: '1px solid #D1D5DB', background: '#fff', cursor: 'pointer', fontSize: '10px', display: 'flex', alignItems: 'center', gap: '3px' }}>
                                      <X size={9} /> Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <div style={{ display: 'flex', gap: '4px', justifyContent: 'center' }}>
                                    <button onClick={() => startEdit(member)} title="Edit" style={{ padding: '3px 6px', border: '1px solid #D1D5DB', background: '#fff', cursor: 'pointer', color: '#6B7280', fontSize: '10px' }}
                                      onMouseEnter={e => { e.currentTarget.style.borderColor = '#1A1A1A'; e.currentTarget.style.color = '#1A1A1A'; }}
                                      onMouseLeave={e => { e.currentTarget.style.borderColor = '#D1D5DB'; e.currentTarget.style.color = '#6B7280'; }}>
                                      <Pencil size={10} />
                                    </button>
                                    <button onClick={() => confirmDelete(member)} title="Delete" style={{ padding: '3px 6px', border: '1px solid #D1D5DB', background: '#fff', cursor: 'pointer', color: '#9CA3AF', fontSize: '10px' }}
                                      onMouseEnter={e => { e.currentTarget.style.borderColor = '#EF4444'; e.currentTarget.style.color = '#EF4444'; }}
                                      onMouseLeave={e => { e.currentTarget.style.borderColor = '#D1D5DB'; e.currentTarget.style.color = '#9CA3AF'; }}>
                                      <Trash2 size={10} />
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </TpsScrollWrapper>

                {familyMembers.length > 0 && (
                  <div className="px-4 py-3 bg-white border-t border-gray-200 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-end gap-2">
                    <span className="text-[11px] text-gray-400 uppercase tracking-wide sm:mr-auto">Print / Export</span>
                    <div className="grid grid-cols-3 sm:flex sm:flex-row gap-2">
                      <button
                        type="button"
                        onClick={() => printHouseholdPdf(path.householdNo, familyMembers)}
                        className="flex items-center justify-center gap-1.5 hover:bg-white hover:text-gray-900 transition-colors"
                        style={{
                          padding: '8px 16px',
                          height: '34px',
                          backgroundColor: '#1A1A1A',
                          color: '#FFFFFF',
                          fontSize: '11px',
                          fontWeight: '500',
                          border: '1px solid #1A1A1A',
                          borderRadius: '0px',
                          textTransform: 'uppercase',
                          letterSpacing: '0.05em',
                          boxSizing: 'border-box',
                          cursor: 'pointer'
                        }}
                      >
                        <Printer size={13} />
                        <span className="hidden sm:inline">Print PDF</span>
                        <span className="sm:hidden">Print</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => exportHouseholdExcel(path.householdNo, familyMembers)}
                        className="flex items-center justify-center gap-1.5 hover:bg-[#1A1A1A] hover:text-white transition-colors"
                        style={{
                          padding: '8px 16px',
                          height: '34px',
                          backgroundColor: '#FFFFFF',
                          color: '#1A1A1A',
                          fontSize: '11px',
                          fontWeight: '500',
                          border: '1px solid #1A1A1A',
                          borderRadius: '0px',
                          textTransform: 'uppercase',
                          letterSpacing: '0.05em',
                          boxSizing: 'border-box',
                          cursor: 'pointer'
                        }}
                      >
                        <FileSpreadsheet size={13} />
                        <span className="hidden sm:inline">Export Excel</span>
                        <span className="sm:hidden">Excel</span>
                      </button>
                      <button
                        type="button"
                        onClick={exportHouseholdJson}
                        className="flex items-center justify-center gap-1.5 hover:bg-[#1A1A1A] hover:text-white transition-colors"
                        style={{
                          padding: '8px 16px',
                          height: '34px',
                          backgroundColor: '#FFFFFF',
                          color: '#1A1A1A',
                          fontSize: '11px',
                          fontWeight: '500',
                          border: '1px solid #1A1A1A',
                          borderRadius: '0px',
                          textTransform: 'uppercase',
                          letterSpacing: '0.05em',
                          boxSizing: 'border-box',
                          cursor: 'pointer'
                        }}
                      >
                        <Download size={13} />
                        <span className="hidden sm:inline">Export JSON</span>
                        <span className="sm:hidden">JSON</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {canBulkEdit && (
        <BulkColumnEditModal
          isOpen={showBulkEditModal}
          user={user}
          initialDistrict={path.district || (districtFilter?.length === 1 ? districtFilter[0] : '')}
          initialTownship={path.township || (townshipFilter?.length === 1 ? townshipFilter[0] : '')}
          initialLocationFilter={path.village || path.ward || path.group || ''}
          onClose={() => setShowBulkEditModal(false)}
          onSuccess={handleBulkEditSuccess}
        />
      )}

      {canBulkDelete && (
        <BulkLocationDeleteModal
          isOpen={showBulkDeleteModal}
          user={user}
          initialDistrict={path.district || (districtFilter?.length === 1 ? districtFilter[0] : '')}
          initialTownship={path.township || (townshipFilter?.length === 1 ? townshipFilter[0] : '')}
          initialLocationKind={path.village ? 'village' : path.ward ? 'ward' : path.group ? 'group' : ''}
          initialLocationName={path.village || path.ward || path.group || ''}
          onClose={() => setShowBulkDeleteModal(false)}
          onSuccess={handleBulkDeleteSuccess}
        />
      )}
    </div>
  );
};

export default Reports;
