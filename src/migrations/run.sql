-- 1) هل يوجد Owner role للشركة؟
SELECT id, name FROM roles
WHERE company_id = '5ccfb94a-27ce-46d2-b8b7-e8c916c58dce' AND name = 'Owner';

-- 2) هل المستخدم مرتبط به؟
SELECT ur.user_id, r.name
FROM user_roles ur
JOIN roles r ON r.id = ur.role_id
WHERE ur.user_id = '667ad397-d872-49d6-abe1-69935e82f9ba';

-- 3) هل Owner role له permissions؟
SELECT COUNT(*) FROM role_permissions rp
WHERE rp.role_id = '9e8b09b3-cc12-4cb7-a3e4-2c0565c93f93';