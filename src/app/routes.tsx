import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import NewPotRedirect from '@/screens/Pots/NewPotRedirect';
import { AppShell, ShellError } from './AppShell';
import { PATHS, type Tab } from './paths';

/** Route handle read by AppShell: which tab is active, or false to hide the bottom nav (sub-screens). */
export interface RouteHandle {
  tab: Tab | false;
  /** The screen says itself what being offline means there, so the shell's offline banner stays away. */
  ownOfflineNotice?: boolean;
}

const TodayScreen = lazy(() => import('@/screens/Today/TodayScreen'));
const DiaryDayScreen = lazy(() => import('@/screens/Diary/DiaryDayScreen'));
const DiaryWeekScreen = lazy(() => import('@/screens/Diary/DiaryWeekScreen'));
const EntryScreen = lazy(() => import('@/screens/Diary/EntryScreen'));
const SearchScreen = lazy(() => import('@/screens/Search/SearchScreen'));
const InsightsScreen = lazy(() => import('@/screens/Insights/InsightsScreen'));
const WeeklyReviewScreen = lazy(() => import('@/screens/Insights/WeeklyReviewScreen'));
const TargetScreen = lazy(() => import('@/screens/Insights/TargetScreen'));
const DishCheckScreen = lazy(() => import('@/screens/Insights/DishCheckScreen'));
const TimingDetailScreen = lazy(() => import('@/screens/Insights/TimingDetailScreen'));
const PlanScreen = lazy(() => import('@/screens/Insights/PlanScreen'));
const MoreScreen = lazy(() => import('@/screens/More/MoreScreen'));
const WeightScreen = lazy(() => import('@/screens/More/WeightScreen'));
const SettingsScreen = lazy(() => import('@/screens/More/SettingsScreen'));
const ExportScreen = lazy(() => import('@/screens/More/ExportScreen'));
const BackupsScreen = lazy(() => import('@/screens/Backups/BackupsScreen'));
const RemindersScreen = lazy(() => import('@/screens/Reminders/RemindersScreen'));
const ComingSoonScreen = lazy(() => import('@/screens/More/ComingSoonScreen'));
const EstimatingScreen = lazy(() => import('@/screens/Log/EstimatingScreen'));
const ReviewScreen = lazy(() => import('@/screens/Log/ReviewScreen'));
const PlateScreen = lazy(() => import('@/screens/Log/PlateScreen'));
const IdeasScreen = lazy(() => import('@/screens/Ideas/IdeasScreen'));
const MenuScreen = lazy(() => import('@/screens/Ideas/MenuScreen'));
const SetupFlow = lazy(() => import('@/screens/Setup/SetupFlow'));
const PlacesScreen = lazy(() => import('@/screens/Places/PlacesScreen'));
const PlaceDetailScreen = lazy(() => import('@/screens/Places/PlaceDetailScreen'));
const UsualsScreen = lazy(() => import('@/screens/Usuals/UsualsScreen'));
const PotsScreen = lazy(() => import('@/screens/Pots/PotsScreen'));
const PotDetailScreen = lazy(() => import('@/screens/Pots/PotDetailScreen'));
const ActivityScreen = lazy(() => import('@/screens/Activity/ActivityScreen'));
const LogWorkoutScreen = lazy(() => import('@/screens/Activity/LogWorkoutScreen'));
const GoalsScreen = lazy(() => import('@/screens/Goals/GoalsScreen'));
const NewGoalScreen = lazy(() => import('@/screens/Goals/NewGoalScreen'));
const GoalDetailScreen = lazy(() => import('@/screens/Goals/GoalDetailScreen'));
const CookScreen = lazy(() => import('@/screens/Cook/CookScreen'));
const LogPotsScreen = lazy(() => import('@/screens/LogPots/LogPotsScreen'));
const GalleryPage = lazy(() => import('@/dev/GalleryPage'));

function page(Component: LazyExoticComponent<ComponentType>) {
  return (
    <Suspense fallback={null}>
      <Component />
    </Suspense>
  );
}

const tab = (t: Tab | false): RouteHandle => ({ tab: t });

export const routes: RouteObject[] = [
  {
    element: <AppShell />,
    errorElement: <ShellError />,
    children: [
      { path: '/', element: page(TodayScreen), handle: tab('today') },
      { path: '/diary', element: page(DiaryDayScreen), handle: tab('diary') },
      { path: '/diary/week', element: page(DiaryWeekScreen), handle: tab('diary') },
      { path: '/diary/entry/:id', element: page(EntryScreen), handle: tab(false) },
      { path: '/diary/search', element: page(SearchScreen), handle: tab(false) },
      { path: '/insights', element: page(InsightsScreen), handle: tab('insights') },
      { path: '/insights/weekly', element: page(WeeklyReviewScreen), handle: tab(false) },
      { path: '/insights/target', element: page(TargetScreen), handle: tab(false) },
      { path: '/insights/dishes', element: page(DishCheckScreen), handle: tab(false) },
      { path: '/insights/timing', element: page(TimingDetailScreen), handle: tab(false) },
      { path: '/insights/plan', element: page(PlanScreen), handle: tab(false) },
      { path: '/more', element: page(MoreScreen), handle: tab('more') },
      { path: '/more/weight', element: page(WeightScreen), handle: tab(false) },
      { path: '/more/settings', element: page(SettingsScreen), handle: tab(false) },
      { path: '/more/export', element: page(ExportScreen), handle: tab(false) },
      { path: '/more/backups', element: page(BackupsScreen), handle: tab(false) },
      { path: '/more/reminders', element: page(RemindersScreen), handle: tab(false) },
      { path: '/more/places', element: page(PlacesScreen), handle: tab(false) },
      { path: '/more/places/:id', element: page(PlaceDetailScreen), handle: tab(false) },
      { path: '/more/usuals', element: page(UsualsScreen), handle: tab(false) },
      { path: '/more/pots', element: page(PotsScreen), handle: tab(false) },
      // Old links and history entries: pots are made by cooking a meal.
      { path: '/more/pots/new', element: <NewPotRedirect />, handle: tab(false) },
      { path: '/more/pots/:id', element: page(PotDetailScreen), handle: tab(false) },
      { path: '/more/activity', element: page(ActivityScreen), handle: tab(false) },
      { path: '/more/activity/new', element: page(LogWorkoutScreen), handle: tab(false) },
      { path: '/more/goals', element: page(GoalsScreen), handle: tab(false) },
      { path: '/more/goals/new', element: page(NewGoalScreen), handle: tab(false) },
      { path: '/more/goals/:id', element: page(GoalDetailScreen), handle: tab(false) },
      { path: '/more/soon/:what', element: page(ComingSoonScreen), handle: tab(false) },
      { path: '/log/estimating', element: page(EstimatingScreen), handle: tab(false) },
      { path: '/log/review', element: page(ReviewScreen), handle: tab(false) },
      { path: '/log/plate', element: page(PlateScreen), handle: tab(false) },
      { path: '/log/pots', element: page(LogPotsScreen), handle: tab(false) },
      // '/cook/new' is a cook id to the screen: it makes a cook and moves on to its address.
      { path: '/cook/:cookId', element: page(CookScreen), handle: { ...tab(false), ownOfflineNotice: true } satisfies RouteHandle },
      { path: '/ideas', element: page(IdeasScreen), handle: tab(false) },
      { path: '/ideas/menu', element: page(MenuScreen), handle: tab(false) },
      { path: '/setup/*', element: page(SetupFlow), handle: tab(false) },
      // Unknown paths go to Today (or to setup, via the shell, before the first run).
      { path: '*', element: <Navigate to={PATHS.today} replace />, handle: tab(false) },
    ],
  },
  { path: '/dev', element: page(GalleryPage) },
];
